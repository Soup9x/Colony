// Colony widget for Scriptable (iPhone and CarPlay). Guide: docs/PHONE_WIDGET.md
//
// Run it once inside Scriptable: it asks for Colony's address and an API key with only the
// "Phone widget" scope, and keeps both in the iPhone's keychain. Then add a small Scriptable
// widget and choose this script.

const SETUP = 'colony-widget'; // keychain entry
const CACHE = 'colony-widget.json';
const REFRESH_MIN = 10; // iOS decides, this is the soonest
const DRIVE_OLD_MIN = 45;

const COLORS = {
  background: '#10141c',
  text: '#ffffff',
  soft: '#a9b4c6',
  ok: '#4ade80',
  warning: '#fbbf24',
  critical: '#ff6b6b',
};

// ---- the address and the key ------------------------------------------------------------------

function readSetup() {
  if (!Keychain.contains(SETUP)) return null;
  return JSON.parse(Keychain.get(SETUP));
}

async function askSetup(before) {
  const a = new Alert();
  a.title = 'Connect to Colony';
  a.message = 'Make a key in Admin → API with only the "Phone widget" scope.';
  a.addTextField('https://colony.example.com', before ? before.url : '');
  a.addSecureTextField(before ? 'API key (empty keeps it)' : 'API key', '');
  a.addAction('Save');
  a.addCancelAction('Cancel');
  if ((await a.presentAlert()) !== 0) return before;
  const url = a.textFieldValue(0).trim().replace(/\/+$/, '');
  const typed = a.textFieldValue(1).trim();
  // A key kept for one address is never sent to another.
  const key = typed || (before && before.url === url ? before.key : '');
  if (!/^https:\/\/[^/\s]+$/i.test(url)) return complain('The address has to start with https://');
  if (!/^colony_/.test(key)) return complain('Paste the whole key. It starts with colony_');
  const setup = { url, key };
  Keychain.set(SETUP, JSON.stringify(setup));
  return setup;

  async function complain(message) {
    const b = new Alert();
    b.title = 'Not saved';
    b.message = message;
    b.addAction('Try again');
    await b.presentAlert();
    return askSetup(before);
  }
}

// ---- asking Colony ----------------------------------------------------------------------------

/** { glance, problem }: the newest answer there is, and why it isn't a new one. */
async function load() {
  const files = FileManager.local();
  const path = files.joinPath(files.documentsDirectory(), CACHE);
  let problem;
  try {
    const setup = readSetup();
    if (!setup) return { glance: null, problem: 'Open Scriptable to connect' };
    const r = new Request(setup.url + '/api/v1/glance');
    r.headers = { Authorization: 'Bearer ' + setup.key, Accept: 'application/json' };
    r.timeoutInterval = 20;
    r.onRedirect = () => null; // the key goes to Colony and nowhere else
    const body = await r.loadString();
    const status = r.response.statusCode;
    if (status === 200) {
      const glance = JSON.parse(body);
      if (!glance.home) throw new Error('not Colony');
      try {
        files.writeString(path, body);
      } catch {
        // Only the fallback is missing then.
      }
      return { glance, problem: null };
    }
    problem =
      status === 401 || status === 403
        ? 'Key not accepted'
        : status === 404
          ? 'Update Colony first'
          : "Can't reach Colony";
  } catch {
    problem = "Can't reach Colony";
  }
  try {
    return { glance: JSON.parse(files.readString(path)), problem };
  } catch {
    return { glance: null, problem };
  }
}

// ---- what it says -----------------------------------------------------------------------------

function clock(date) {
  const f = new DateFormatter();
  f.useNoDateStyle();
  f.useShortTimeStyle();
  return f.string(date);
}

/** The lines of the widget, from Colony's answer. */
function lines({ glance, problem }, now) {
  const out = { tone: 'ok', symbol: 'checkmark.circle.fill', title: 'All good', more: '' };
  const home = glance && glance.home;
  if (problem || !home || home.state === 'unknown') {
    // Old good news isn't news: say what is known now.
    out.tone = 'warning';
    out.symbol = 'wifi.exclamationmark';
    out.title = problem || 'Status unknown';
  } else if (home.state !== 'ok') {
    out.tone = home.state === 'critical' ? 'critical' : 'warning';
    out.symbol = 'exclamationmark.triangle.fill';
    out.title = home.title;
    const more = [];
    if (home.detail && home.detail.length <= 22) more.push(home.detail);
    if (home.problems > 1) more.push('+' + (home.problems - 1) + ' more');
    out.more = more.join(' · ');
  } else if (home.unchecked.length) {
    out.more = home.unchecked.length + ' not checked';
  }

  const next = glance && glance.next;
  if (next) {
    const start = next.start ? new Date(next.start) : null;
    const passed = start && start.getTime() <= now.getTime();
    let when = 'Today';
    if (next.when === 'overdue') when = 'Overdue';
    else if (next.when === 'now' || passed) when = 'Now';
    else if (next.when === 'tomorrow') when = start ? 'Tomorrow ' + clock(start) : 'Tomorrow';
    else if (start) when = clock(start);
    // From an old answer, only what is still ahead is worth showing.
    if (!problem || (start && !passed)) out.next = { when, title: next.title };
  }

  const drive = glance && glance.drive;
  if (drive && now.getTime() - Date.parse(drive.at) < DRIVE_OLD_MIN * 60000) {
    const late = drive.usualMinutes === null ? 0 : drive.minutes - drive.usualMinutes;
    out.drive = {
      text: drive.to + ' ' + drive.minutes + ' min',
      late: late >= 3 ? '+' + late : '',
    };
  }
  out.updated = glance ? 'Updated ' + clock(new Date(glance.at)) : '';
  return out;
}

// ---- drawing ----------------------------------------------------------------------------------

function text(parent, value, font, color, max) {
  const t = parent.addText(value);
  t.font = font;
  t.textColor = new Color(color);
  t.lineLimit = max || 1;
  t.minimumScaleFactor = 0.75;
  return t;
}

function draw(l) {
  const w = new ListWidget();
  w.backgroundColor = new Color(COLORS.background);
  w.setPadding(12, 12, 10, 12);
  w.refreshAfterDate = new Date(Date.now() + REFRESH_MIN * 60000);

  const tone = COLORS[l.tone];
  const top = w.addStack();
  top.centerAlignContent();
  top.spacing = 6;
  const icon = top.addImage(SFSymbol.named(l.symbol).image);
  icon.imageSize = new Size(20, 20);
  icon.tintColor = new Color(tone);
  text(
    top,
    l.title,
    Font.boldSystemFont(l.title.length > 20 ? 13 : l.title.length > 12 ? 15 : 19),
    tone,
    2,
  );
  if (l.more) text(w, l.more, Font.mediumSystemFont(11), COLORS.soft);

  if (l.next) {
    w.addSpacer(null);
    text(w, l.next.when, Font.semiboldSystemFont(12), COLORS.soft);
    text(w, l.next.title, Font.semiboldSystemFont(15), COLORS.text);
  }
  if (l.drive) {
    w.addSpacer(null);
    const row = w.addStack();
    row.centerAlignContent();
    row.spacing = 5;
    const car = row.addImage(SFSymbol.named('car.fill').image);
    car.imageSize = new Size(16, 16);
    car.tintColor = new Color(COLORS.soft);
    text(row, l.drive.text, Font.semiboldSystemFont(14), COLORS.text);
    if (l.drive.late) text(row, l.drive.late, Font.semiboldSystemFont(13), COLORS.warning);
  }
  w.addSpacer(null);
  if (l.updated) text(w, l.updated, Font.systemFont(10), COLORS.soft);
  return w;
}

// ---- run --------------------------------------------------------------------------------------

async function main() {
  if (!config.runsInWidget) {
    let setup = readSetup();
    if (setup) {
      const a = new Alert();
      a.title = 'Colony widget';
      a.addAction('Preview');
      a.addAction('Change address or key');
      a.addCancelAction('Close');
      const choice = await a.presentAlert();
      if (choice === -1) return;
      if (choice === 1) setup = await askSetup(setup);
    } else setup = await askSetup(null);
    if (!setup) return;
  }
  const w = draw(lines(await load(), new Date()));
  if (config.runsInWidget) Script.setWidget(w);
  else await w.presentSmall();
}

await main();
Script.complete();

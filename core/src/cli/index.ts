/**
 * `colony` — admin CLI inside the container:
 *   docker exec colony colony setup-code            show the one-time setup code
 *   docker exec colony colony setup-code --status   print "pending" or "complete"
 *   docker exec colony colony setup-code --plain    just the code (for scripts)
 *   docker exec colony colony reset-admin [name]    temporary admin password, 2FA off
 *   docker exec colony colony backup list|create|restore <id>
 */
import { MANUAL_KEEP } from '../backup/service.js';
import { parseArgs } from 'node:util';
import { adminNames, resetAdmin } from '../auth/resetAdmin.js';
import { loadConfig } from '../config.js';
import { createBackup, listBackups, requestRestore } from '../backup/backups.js';
import { createDb } from '../db/client.js';
import { CORE_VERSION } from '../version.js';
import { box, readSetupCode } from '../setup/setupCode.js';

const HELP = `Usage: colony <command>

Commands:
  setup-code [--status|--plain]
                          Show the one-time setup code (until setup is finished)
  reset-admin [username]  Reset an admin's password and 2FA (name one if there are several)
  backup list             List the backups (newest first)
  backup create           Back up the database and data files now
  backup restore <id>     Restore a backup at the next start, then restart Colony:
                            docker compose up -d --force-recreate colony
  help                    Show this help
`;

async function setupCode(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { status: { type: 'boolean' }, plain: { type: 'boolean' } },
  });
  const config = loadConfig();
  const { db, pool } = createDb(config.databaseUrl);
  try {
    const s = await readSetupCode(db, config.dataDir);
    if (values.status) {
      console.log(s?.status ?? 'unknown');
      return s ? 0 : 1;
    }
    if (!s) {
      console.error('No setup code yet. Is Colony still starting? Check: docker logs colony');
      return 1;
    }
    if (s.status === 'complete') {
      console.log('Setup is already complete. Sign in with your admin account.');
      console.log('Forgot the password? Run: docker exec colony colony reset-admin');
      return 0;
    }
    console.log(values.plain ? s.code : box(['Colony setup code', '', s.code]));
    return 0;
  } finally {
    await pool.end();
  }
}

async function resetAdminCmd(args: string[]): Promise<number> {
  const config = loadConfig();
  const { db, pool } = createDb(config.databaseUrl);
  try {
    const admins = await adminNames(db);
    if (!admins.length) {
      console.error('There is no admin account yet. Finish setup with: colony setup-code');
      return 1;
    }
    const name = args[0] ?? (admins.length === 1 ? admins[0]! : null);
    const r = name === null ? null : await resetAdmin(db, name);
    if (!r) {
      console.error(
        name === null ? 'There are several admins. Say which one:' : `There is no admin "${name}".`,
      );
      for (const a of admins) console.error(`  colony reset-admin ${a}`);
      return 1;
    }
    console.log(
      box([
        'Admin password reset.',
        '',
        `Username:            ${r.username}`,
        `Temporary password:  ${r.password}`,
        '',
        'Sign in with it; Colony will ask you to choose a new one.',
        'Two-factor authentication was switched off; turn it back on',
        'under Settings → Security. Their sessions were signed out.',
      ]),
    );
    return 0;
  } finally {
    await pool.end();
  }
}

async function backupCmd(args: string[]): Promise<number> {
  const config = loadConfig();
  const [sub, id] = args;
  if (sub === 'list') {
    const all = await listBackups(config.dataDir);
    if (!all.length) console.log('No backups yet.');
    for (const b of all) {
      const mb = ((b.files.db.size + b.files.data.size) / 1e6).toFixed(1);
      console.log(`${b.id}  ${b.kind.padEnd(10)}  ${b.label}  (Colony ${b.coreVersion}, ${mb} MB)`);
    }
    return 0;
  }
  if (sub === 'create') {
    const b = await createBackup({
      databaseUrl: config.databaseUrl,
      dataDir: config.dataDir,
      kind: 'manual',
      label: 'colony backup create',
      coreVersion: config.build.version || CORE_VERSION,
      keep: MANUAL_KEEP,
    });
    console.log(`Backed up: ${b.id}`);
    return 0;
  }
  if (sub === 'restore' && id) {
    await requestRestore(config.dataDir, id, 'colony backup restore');
    console.log(
      [
        `Colony restores ${id} the next time it starts. Restart it now, from the install folder:`,
        '  docker compose up -d --force-recreate colony',
        'The database and data files go back to that backup; anything newer is lost.',
      ].join('\n'),
    );
    return 0;
  }
  console.error(`Usage: colony backup list | create | restore <id>`);
  return 2;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'setup-code':
      return setupCode(rest);
    case 'reset-admin':
      return resetAdminCmd(rest);
    case 'backup':
      return backupCmd(rest);
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return 0;
    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);

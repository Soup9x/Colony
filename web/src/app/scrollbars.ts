let sheet: CSSStyleSheet | undefined;

/**
 * Slim scrollbars inside a module's element. Their color comes from the tile around it
 * (`scrollbar-color` in app.css is inherited, also into shadow roots), but the width isn't
 * inherited, so it's added to the element's own styles. `*` loses to any rule of the module's.
 */
export function slimScrollbars(el: HTMLElement) {
  if (!el.shadowRoot) return;
  if (!sheet) {
    sheet = new CSSStyleSheet();
    sheet.replaceSync('* { scrollbar-width: thin; }');
  }
  el.shadowRoot.adoptedStyleSheets.push(sheet);
}

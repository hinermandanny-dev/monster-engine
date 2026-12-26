// The diagnostics panel: named rows, toggled with the ` key. Later systems add their own rows.
export function createPanel(root) {
  const rows = new Map();
  let buttons = null;   // the last row, under every named one, whenever those appear
  return {
    set(name, value) {
      let cell = rows.get(name);
      if (!cell) {
        const line = root.insertBefore(document.createElement('div'), buttons);
        line.appendChild(document.createElement('dt')).textContent = name;
        cell = line.appendChild(document.createElement('dd'));
        rows.set(name, cell);
      }
      cell.textContent = String(value);
    },
    get: (name) => rows.get(name)?.textContent,
    toggle() { root.hidden = !root.hidden; },
    // Hidden with the rest.
    button(label, act) {
      buttons ??= root.appendChild(document.createElement('div'));
      const button = buttons.appendChild(document.createElement('button'));
      button.textContent = label;
      // Not left focused: the game's keys would press it again.
      button.addEventListener('click', () => { button.blur(); act(); });
    },
  };
}

// The diagnostics panel: named rows, toggled with the ` key. Later systems add their own rows.
export function createPanel(root) {
  const rows = new Map();
  return {
    set(name, value) {
      let cell = rows.get(name);
      if (!cell) {
        const line = root.appendChild(document.createElement('div'));
        line.appendChild(document.createElement('dt')).textContent = name;
        cell = line.appendChild(document.createElement('dd'));
        rows.set(name, cell);
      }
      cell.textContent = String(value);
    },
    get: (name) => rows.get(name)?.textContent,
    toggle() { root.hidden = !root.hidden; },
  };
}

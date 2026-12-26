function materialTree(folder, room, classify, query = '') {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  function visit(parent) {
    const nodes = [];
    for (const file of parent.children) {
      const folder = Array.isArray(file.children);
      if (!folder && !/\.(md|pdf|canvas|mp4|mov|webm|mkv|m4v|ogv|mp3|m4a|wav|flac|ogg|aac)$/i.test(file.path)) continue;
      const added = room[classify(file)]?.includes(file.path);
      if (added && !folder) continue;
      const children = folder ? visit(file) : null;
      const path = file.path.toLowerCase();
      if (!children?.length && !words.every(word => path.includes(word))) continue;
      nodes.push({ file, children, added });
    }
    return nodes.sort((a, b) => Number(!!b.children) - Number(!!a.children)
      || a.file.name.localeCompare(b.file.name, undefined, { numeric: true }));
  }
  return visit(folder);
}

function openMaterialTree(app, room, classify, submit) {
  const { Modal, Menu, setIcon, Notice } = require('obsidian');
  const modal = new Modal(app);
  modal.setTitle('Add material');
  const root = modal.contentEl;
  root.classList.add('sh-picker');
  const selected = new Set();
  const expanded = new Set();
  function element(parent, tag, text = '') {
    const el = parent.ownerDocument.createElement(tag);
    el.textContent = text;
    parent.append(el);
    return el;
  }
  const search = element(root, 'input');
  search.type = 'search';
  search.placeholder = 'Search vault…';
  search.setAttribute('aria-label', 'Search vault');
  const tree = element(root, 'section');
  const footer = element(root, 'footer');
  const count = element(footer, 'span');
  count.setAttribute('aria-live', 'polite');
  element(footer, 'button', 'Cancel').onclick = () => modal.close();
  const add = element(footer, 'button');
  add.className = 'mod-cta';
  add.onclick = () => {
    if ([...selected].some(file => app.vault.getAbstractFileByPath(file.path) !== file)) {
      new Notice('A selected item moved or was deleted. Reopen the picker to refresh.');
      return;
    }
    modal.close();
    submit([...selected]);
  };
  function update() {
    count.textContent = selected.size + ' selected';
    add.disabled = !selected.size;
    add.textContent = selected.size ? 'Add ' + selected.size : 'Add';
  }
  function render(parent, nodes, searching) {
    if (!nodes.length) element(parent, 'small', 'No available material');
    for (const { file, children, added } of nodes) {
      if (!children) {
        const label = element(parent, 'label');
        const box = element(label, 'input');
        box.type = 'checkbox';
        box.checked = selected.has(file);
        box.onchange = () => {
          if (box.checked) selected.add(file);
          else selected.delete(file);
          update();
        };
        element(label, 'span', file.name);
        continue;
      }
      const row = element(parent, 'div');
      const toggle = element(row, 'button');
      const arrow = element(toggle, 'span');
      setIcon(element(toggle, 'span'), 'folder');
      element(toggle, 'span', file.name);
      const branch = element(parent, 'section');
      function expand(open) {
        toggle.setAttribute('aria-expanded', String(open));
        setIcon(arrow, open ? 'chevron-down' : 'chevron-right');
        branch.hidden = !open;
        if (open && !branch.childElementCount) render(branch, children, searching);
      }
      toggle.onclick = () => {
        const open = branch.hidden;
        if (!searching) {
          if (open) expanded.add(file);
          else expanded.delete(file);
        }
        expand(open);
      };
      expand(searching || expanded.has(file));
      if (added) {
        element(row, 'small', 'Added');
        continue;
      }
      const more = element(row, 'button');
      more.title = 'Folder actions for ' + file.name;
      more.setAttribute('aria-label', more.title);
      function mark() {
        setIcon(more, selected.has(file) ? 'check' : 'ellipsis');
        more.setAttribute('aria-pressed', String(selected.has(file)));
        update();
      }
      mark();
      more.onclick = () => {
        const menu = new Menu();
        menu.addItem(item => item.setTitle(selected.has(file) ? 'Deselect folder' : 'Select entire folder')
          .setIcon('folder').onClick(() => {
            if (selected.has(file)) selected.delete(file);
            else selected.add(file);
            mark();
          }));
        const rect = more.getBoundingClientRect();
        menu.showAtPosition({ x: rect.left, y: rect.bottom });
      };
    }
  }
  function refresh() {
    tree.replaceChildren();
    const query = search.value.trim();
    render(tree, materialTree(app.vault.getRoot(), room, classify, query), !!query);
    tree.scrollTop = 0;
    update();
  }
  search.oninput = refresh;
  refresh();
  modal.open();
  search.focus();
}

module.exports = { materialTree, openMaterialTree };

const { FuzzySuggestModal, Notice, setIcon } = require('obsidian');

const readingFolder = 'Things to read';
const shortcuts = [
  ['O’Reilly', 'book-open', 'https://learning.oreilly.com/home/'],
  ['Coursera', 'graduation-cap', 'https://www.coursera.org/'],
  ['Manning', 'library', 'https://livebook.manning.com/'],
  [readingFolder, 'folder-open'],
];

function pickReading(plugin, leaf) {
  const { vault } = plugin.app;
  const prefix = readingFolder + '/';
  const files = vault.getFiles().filter(file => file.path.startsWith(prefix));
  if (!files.length) return new Notice(`No files found in ${readingFolder}.`);
  const picker = new class extends FuzzySuggestModal {
    getItems() { return files; }
    getItemText(file) { return file.path.slice(prefix.length); }
    onChooseItem(file) {
      plugin.run(() => leaf.openFile(file, { active: true }));
    }
  }(plugin.app);
  picker.setPlaceholder(`Search ${readingFolder}…`);
  picker.open();
}

function installNewTab(plugin) {
  const { workspace } = plugin.app;
  const mounted = new Map();
  function sync() {
    if (plugin.unloading) return;
    const lists = new Map();
    for (const leaf of workspace.getLeavesOfType('empty')) {
      const list = leaf.view.containerEl?.querySelector('.empty-state-action-list');
      if (list) lists.set(list, leaf);
    }
    for (const [list, actions] of mounted) {
      if (lists.has(list) && actions.every(action => action.parentElement === list)) continue;
      actions.forEach(action => action.remove());
      mounted.delete(list);
    }
    for (const [list, leaf] of lists) {
      if (mounted.has(list)) continue;
      const native = list.querySelector('button.text-icon-button');
      const actions = shortcuts.map(([title, icon, url]) => {
        const action = list.createEl('button', {
          cls: native?.className || 'text-icon-button', attr: { type: 'button' },
        });
        setIcon(action.createSpan({ cls: 'text-button-icon' }), icon);
        action.createSpan({ cls: 'text-button-label', text: title });
        action.onclick = () => plugin.run(() => {
          if (!url) return pickReading(plugin, leaf);
          return plugin.webviewManager.openUrlInLeaf(leaf, { title, url });
        });
        return action;
      });
      mounted.set(list, actions);
    }
  }
  workspace.onLayoutReady(sync);
  plugin.registerEvent(workspace.on('layout-change', sync));
  plugin.registerEvent(workspace.on('active-leaf-change', sync));
  plugin.register(() => {
    for (const actions of mounted.values()) actions.forEach(action => action.remove());
    mounted.clear();
  });
}

module.exports = { installNewTab };

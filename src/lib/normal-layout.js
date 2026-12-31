// Keep tab instances distinct even when two panes display the same note.
function captureTree(workspace, notes, readers) {
  const refs = new Map();
  notes.forEach(({ leaf }, note) => {
    const state = leaf.getViewState?.().state;
    refs.set(leaf, { note, mode: state?.mode, source: state?.source });
  });
  readers.forEach(({ leaf }, reader) => refs.set(leaf, { reader }));
  function visit(node) {
    const size = node.dimension ?? node.size;
    if (node.children.some(child => refs.has(child))) {
      const tabs = node.children.flatMap((leaf, index) => refs.has(leaf) ? [{
        ...refs.get(leaf), selected: index === node.currentTab, active: leaf === workspace.activeLeaf,
      }] : []);
      return { size, tabs };
    }
    const children = node.children.filter(child => child.children).map(visit).filter(Boolean);
    return children.length ? { size, direction: node.direction || 'vertical', children } : null;
  }
  return visit(workspace.rootSplit);
}

async function restoreTree(manager, room, saved, options = {}) {
  const { workspace } = manager;
  const { excluded } = require('./materials');
  function prune(node) {
    if (node?.tabs) {
      const tabs = node.tabs.flatMap(tab => {
        if (tab.note != null) {
          const path = saved.leftFiles[tab.note];
          if (!path || !/\.(md|canvas)$/i.test(path) || excluded(room, path)) return [];
          const file = manager.plugin.app.vault.getAbstractFileByPath(path);
          return file ? [{ ...tab, file }] : [];
        }
        const source = saved.rightItems[tab.reader];
        if (!source || excluded(room, source.kind === 'pdf' ? source.file : source)) return [];
        const item = manager.resolveReaderItem(room, source, options);
        return manager.validReaderItem(item) ? [{ ...tab, item }] : [];
      });
      return tabs.length ? { ...node, tabs } : null;
    }
    const children = node?.children?.map(prune).filter(Boolean);
    if (!children?.length) return null;
    return children.length === 1 ? { ...children[0], size: node.size } : { ...node, children };
  }
  const tree = prune(saved.tree);
  if (!tree) return null;
  const selections = [], sizes = [];
  let active;
  async function build(node, first) {
    if (node.tabs) {
      let selected = first;
      for (const [index, tab] of node.tabs.entries()) {
        const leaf = index ? manager.newTab(first.parent) : first;
        if (tab.file) await leaf.openFile(tab.file, tab.mode ?
          { state: { mode: tab.mode, source: tab.source } } : undefined);
        else await manager.openReader(leaf, { ...tab.item, classroomId: room.id });
        if (tab.selected) selected = leaf;
        if (tab.active) active = leaf;
      }
      selections.push(selected);
      return;
    }
    const anchors = [first];
    while (anchors.length < node.children.length) {
      anchors.push(workspace.createLeafBySplit(anchors.at(-1), node.direction));
    }
    sizes.push({ anchors, node });
    for (const [index, child] of node.children.entries()) await build(child, anchors[index]);
  }
  await build(tree, manager.createTabGroup());
  // Detaching outgoing tabs can collapse temporary splits. Size the final tree.
  return () => {
    for (const { anchors, node } of sizes) {
      const total = node.children.reduce((sum, child) => sum + (child.size || 1), 0);
      // A nested split can wrap the original anchor in several more groups.
      const paths = anchors.map(leaf => {
        const path = [];
        for (let part = leaf.parent; part && part !== workspace.rootSplit; part = part.parent) path.unshift(part);
        return path;
      });
      let depth = 0;
      while (paths[0][depth] && paths.every(path => path[depth] === paths[0][depth])) depth++;
      paths.forEach((path, index) => {
        path[depth]?.setDimension?.(100 * (node.children[index].size || 1) / total);
      });
      (paths[0][depth - 1] || workspace.rootSplit).recomputeChildrenDimensions?.();
    }
    for (const leaf of selections) leaf.parent.selectTab(leaf);
    workspace.setActiveLeaf(active || selections[0], { focus: true });
  };
}

module.exports = { captureTree, restoreTree };

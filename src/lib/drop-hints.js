function showHints(panel, source, event) {
  if (!panel) return;
  const targets = [...panel.querySelectorAll('button, summary, .sh-material')].filter(el => el.shDropHint);
  const tray = panel.querySelector('.sh-drop-tray');
  const tip = tray?.querySelector('.sh-drop-tip');
  let option = null;
  function update(event) {
    if (option === event.altKey) return;
    option = event.altKey;
    for (const el of targets) {
      const label = el.shDropHint(option);
      if (label) el.dataset.dropHint = label;
      else delete el.dataset.dropHint;
    }
    if (tip) tip.textContent = option ? 'Release Option to move' : 'Hold Option to copy to another classroom';
  }
  function clear() {
    panel.removeEventListener('dragover', update, true);
    panel.removeEventListener('drop', clear, true);
    source.removeEventListener('dragend', clear);
    panel.classList.remove('sh-dragging');
    if (tray) tray.hidden = true;
    for (const el of targets) {
      delete el.dataset.dropHint;
      delete el.dataset.linkHint;
    }
  }
  update(event);
  panel.addEventListener('dragover', update, true);
  panel.addEventListener('drop', clear, true);
  source.addEventListener('dragend', clear);
}

module.exports = { showHints };

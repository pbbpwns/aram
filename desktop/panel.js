// Side panel shown with the augment badges: the champion's first skill order and top core builds.
// Sizes use --u, 1% of the game's height, so the panel scales with resolution and Windowed mode.
(function (root) {
  const percent = (value) => `${Number(value).toFixed(1)}%`;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function chevron() {
    return element('span', 'chevron', '›');
  }

  // panel: { skillOrder: [{ key, name }], builds: [{ items: [{ id, name }], pick, win, games }] }; itemIcon: URL with {id}.
  function render(container, panel, itemIcon) {
    container.replaceChildren();
    if (panel.skillOrder.length) {
      container.append(element('div', 'panel-heading', 'Skill order'));
      const keys = element('div', 'skill-keys');
      panel.skillOrder.forEach((skill, index) => {
        if (index) keys.append(chevron());
        keys.append(element('span', 'skill-key', skill.key));
      });
      container.append(keys, element('div', 'panel-note', panel.skillOrder.map((skill) => skill.name).join(' · ')));
    }
    if (panel.builds.length) {
      container.append(element('div', 'panel-heading', 'Core builds'));
      panel.builds.forEach((build) => {
        const icons = element('div', 'build-items');
        build.items.forEach((item, index) => {
          if (index) icons.append(chevron());
          const icon = element('img', 'item-icon');
          icon.src = itemIcon.replace('{id}', item.id);
          icon.alt = item.name;
          icon.title = item.name;
          icons.append(icon);
        });
        const games = build.games === null ? '' : ` · ${build.games} ${build.games === 1 ? 'game' : 'games'}`;
        const row = element('div', 'build');
        row.append(icons, element('div', 'panel-note', `${percent(build.pick)} pick · ${percent(build.win)} win${games}`));
        container.append(row);
      });
    }
  }

  root.AramPanel = { render };
})(typeof self !== 'undefined' ? self : this);

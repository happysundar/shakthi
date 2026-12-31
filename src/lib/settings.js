const { PluginSettingTab, Modal, Setting, SecretComponent, Notice } = require('obsidian');
const { normalizeClassroom } = require('./store');
const { browserFor, domainOf, labels } = require('./browser');

const pathFields = [
  ['folderPaths', 'Folders'], ['notePaths', 'Pinned notes'],
  ['canvasPaths', 'Canvases'], ['pdfPaths', 'PDFs'],
];
const selectorFields = [
  ['signInTrigger', 'Sign-in trigger'], ['usernameInput', 'Username input'],
  ['nextButton', 'Next button'], ['passwordInput', 'Password input'], ['submitButton', 'Submit button'],
];

class ShakthiSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    new Preferences(this.plugin, this.containerEl).display();
  }
}

const sections = [
  { key: 'classrooms', title: 'Classrooms', icon: 'library' },
  { key: 'browser', title: 'Browser preferences', icon: 'globe' },
  { key: 'logins', title: 'Site logins', icon: 'key-round' },
];

function openPreferences(plugin, section) {
  const modal = new Modal(plugin.app);
  modal.setTitle(section.title);
  modal.contentEl.addClass('sh-preferences');
  modal.onOpen = () => new Preferences(plugin, modal.contentEl, section).display();
  modal.open();
}

class Preferences {
  constructor(plugin, containerEl, section) {
    this.plugin = plugin;
    this.app = plugin.app;
    this.containerEl = containerEl;
    this.section = section;
  }

  display() {
    this.containerEl.empty();
    for (const section of this.section ? [this.section] : sections) {
      const heading = new Setting(this.containerEl).setHeading();
      if (!this.section) heading.setName(section.title);
      this[section.key](this.plugin.store.data, heading);
    }
  }

  classrooms(data, heading) {
    heading.addButton(button =>
      button.setButtonText('Add classroom').onClick(() => this.change(() => {
        data.classrooms.push(normalizeClassroom({ id: crypto.randomUUID(), name: 'New classroom' }));
      }, true)));
    data.classrooms.forEach((classroom, index) => this.renderClassroom(classroom, index));
  }

  browser(data, heading) {
    if (this.section) heading.settingEl.remove();
    const prefs = data.browserPreferences ||= {};
    const domains = new Set(['oreilly.com', 'coursera.org', 'manning.com', ...Object.keys(prefs)]);
    for (const room of data.classrooms) {
      for (const site of room.websites) domains.add(domainOf(site.url));
    }
    for (const domain of [...domains].filter(Boolean).sort()) {
      const fallback = browserFor({ url: 'https://' + domain });
      new Setting(this.containerEl).setName(domain).addDropdown(dropdown => dropdown
        .addOption('default', `Default (${labels[fallback]})`).addOptions(labels)
        .setValue(prefs[domain] || 'default').onChange(value => this.change(() => {
          if (value === 'default') delete prefs[domain];
          else prefs[domain] = value;
        })));
    }
  }

  logins(data, heading) {
    heading.addButton(button =>
      button.setButtonText('Add site login').onClick(() => this.change(() => {
        data.siteLogins.push({
          id: crypto.randomUUID(), name: 'New site login', domain: '', loginUrl: '',
          enabled: true, use1Password: true, opItem: '', username: '', passwordSecret: '',
          syncedPassword: '', taughtSelectors: {},
        });
      }, true)));
    data.siteLogins.forEach(site => this.renderSite(site));
  }

  async change(update, render = false) {
    try {
      await update();
      await this.plugin.store.save();
      this.plugin.refreshClassroomUi();
      if (render) this.display();
    } catch (error) {
      console.error('[Shakthi]', error);
      new Notice('Could not save Shakthi settings');
    }
  }

  group(title) {
    const group = this.containerEl.createEl('details', { cls: 'shakthi-settings-group' });
    const label = group.createEl('summary', { text: title });
    return { group, label };
  }

  text(parent, name, value, update, type = 'text') {
    return new Setting(parent).setName(name).addText(text => {
      text.setValue(String(value ?? ''));
      text.inputEl.type = type;
      text.inputEl.addEventListener('change', () => this.change(() => update(text.getValue().trim())));
    });
  }

  toggle(parent, name, value, update) {
    return new Setting(parent).setName(name).addToggle(toggle =>
      toggle.setValue(value).onChange(value => this.change(() => update(value))));
  }

  renderClassroom(classroom, index) {
    const { group, label } = this.group(classroom.name);
    if (this.section && classroom.id === this.plugin.store.data.activeClassroomId) group.open = true;
    const { store } = this.plugin;
    const classrooms = store.data.classrooms;
    new Setting(group).setName('Classroom order').addButton(button => button.setButtonText('Move up')
      .setDisabled(index === 0).onClick(() => this.change(() => {
        classrooms.splice(index - 1, 0, ...classrooms.splice(index, 1));
      }, true))).addButton(button => button.setButtonText('Move down')
      .setDisabled(index === classrooms.length - 1).onClick(() => this.change(() => {
        classrooms.splice(index + 1, 0, ...classrooms.splice(index, 1));
      }, true))).addButton(button => button.setButtonText('Delete classroom').setWarning()
      .onClick(() => {
        if (!group.ownerDocument.defaultView.confirm('Delete the classroom "' + classroom.name + '"?')) return;
        return this.change(async () => {
          if (store.data.activeClassroomId === classroom.id) await this.plugin.layout.exitClassroom();
          const position = classrooms.indexOf(classroom);
          if (position >= 0) classrooms.splice(position, 1);
          if (store.data.lastClassroomId === classroom.id) store.data.lastClassroomId = null;
        }, true);
      }));
    this.text(group, 'Name', classroom.name, value => {
      classroom.name = value || 'Untitled';
      label.textContent = classroom.name;
    });
    for (const [key, name] of pathFields) {
      new Setting(group).setName(name).setDesc('Enter one vault-relative path per line.').addTextArea(area => {
        area.setValue(classroom[key].join('\n'));
        area.inputEl.addEventListener('change', () => this.change(() => {
          classroom[key] = [...new Set(area.getValue().split('\n').map(path => path.trim()).filter(Boolean))];
        }));
      });
    }
    this.plugin.renderPaperSelector(group, classroom);
    new Setting(group).setName('Websites').setHeading();
    const websites = group.createDiv();
    const renderWebsites = () => {
      websites.empty();
      for (const site of classroom.websites) {
        const entry = websites.createDiv();
        new Setting(entry).setName(site.title || site.url).setDesc(site.url || '')
          .addButton(button => button.setButtonText('Edit').onClick(() =>
            this.plugin.explorer.editWebsite(classroom, site, renderWebsites)))
          .addButton(button => button.setButtonText('Remove website')
          .onClick(async () => {
            await this.change(() => { classroom.websites = classroom.websites.filter(item => item !== site); });
            renderWebsites();
          }));
      }
    };
    new Setting(group).addButton(button => button.setButtonText('Add website').onClick(() =>
      this.plugin.explorer.editWebsite(classroom, null, renderWebsites)));
    renderWebsites();
  }

  renderSite(site) {
    const { group, label } = this.group(site.name || site.domain || 'Site login');
    const update = key => value => {
      site[key] = value;
      this.plugin.webviewManager.invalidateCredentials?.(site.domain);
    };
    this.text(group, 'Name', site.name, value => {
      site.name = value;
      label.textContent = value || site.domain || 'Site login';
    });
    this.toggle(group, 'Enable site login', site.enabled !== false, update('enabled'));
    this.text(group, 'Domain', site.domain, update('domain'));
    this.text(group, 'Login URL', site.loginUrl, update('loginUrl'), 'url');
    this.toggle(group, 'Use 1Password', site.use1Password, update('use1Password'));
    this.text(group, '1Password item UUID or title', site.opItem, update('opItem'));
    this.text(group, 'Username', site.username, update('username'));
    if (typeof SecretComponent === 'function') {
      const setting = new Setting(group).setName('Keychain secret');
      new SecretComponent(this.app, setting.controlEl).setValue(site.passwordSecret || '')
        .onChange(value => this.change(() => update('passwordSecret')(value)));
    } else {
      this.text(group, 'Keychain secret name', site.passwordSecret, update('passwordSecret'));
    }
    this.text(group, 'Synced password stored in plugin data', site.syncedPassword, update('syncedPassword'), 'password');
    for (const [key, name] of selectorFields) {
      this.text(group, name + ' selector', site.taughtSelectors?.[key], value => {
        (site.taughtSelectors ||= {})[key] = value;
      });
    }
    new Setting(group).addButton(button => button.setButtonText('Delete site login').setWarning()
      .onClick(() => {
        if (!group.ownerDocument.defaultView.confirm('Delete this site login?')) return;
        return this.change(() => {
          const { data } = this.plugin.store;
          data.siteLogins = data.siteLogins.filter(item => item !== site);
          this.plugin.webviewManager.invalidateCredentials?.(site.domain);
        }, true);
      }));
  }
}

module.exports = { ShakthiSettingTab, sections, openPreferences };

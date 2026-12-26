var
  kind = require('enyo/kind'),
  Model = require('enyo/Model'),
  DetailsPanel = require('./DetailsPanel'),
  Overlay = require('moonstone/Overlay'),
  Item = require('moonstone/Item'),
  SelectableItem = require('moonstone/SelectableItem'),
  ContextualPopupDecorator = require('moonstone/ContextualPopupDecorator'),
  ContextualPopup = require('moonstone/ContextualPopup'),
  Button = require('moonstone/Button'),
  Group = require('enyo/Group'),
  IconButton = require('moonstone/IconButton'),
  Icon = require('moonstone/Icon'),
  Scroller = require('moonstone/Scroller'),
  MoonImage = require('moonstone/Image'),
  Marquee = require('moonstone/Marquee'),
  Panel = require('moonstone/Panel'),
  Source = require('enyo/Source'),
  Popup = require('moonstone/Popup'),
  Spinner = require('moonstone/Spinner'),
  Divider = require('moonstone/Divider'),
  InputDecorator = require('moonstone/InputDecorator'),
  Input = require('moonstone/Input'),
  DataGridList = require('moonstone/DataGridList'),
  FittableColumns = require('layout/FittableColumns'),
  FittableRows = require('layout/FittableRows'),
  AjaxSource = require('enyo/AjaxSource'),
  Ajax = require('enyo/Ajax'),
  Collection = require('enyo/Collection'),
  resolveURL = require('../baseurl').resolveURL,
  LunaService = require('enyo-webos/LunaService'),
  Spotlight = require('spotlight'),
  ConfigUtils = require('../configutils.js'),
  SettingsPanel = require('./SettingsPanel.js');

// TODO: Support pagniation https://repo.webosbrew.org/api/apps/{page}.json
// Page starts with 1

// Category titles come from the repositories' categories.json, which repogen
// publishes next to apps.json; a category no repository describes shows its
// id as-is. Keyed by repository URL.
var categoryMeta = {};
// the configured repository URLs, official first (the sidebar's order)
var categoryRepoOrder = [];

function officialFirst(urls) {
  var official = urls.filter(function (u) { return u === ConfigUtils.repositoryBaseURL; });
  return official.concat(urls.filter(function (u) { return u !== ConfigUtils.repositoryBaseURL; }));
}

// The package's own repository first; otherwise the configured repositories,
// official first, in the order the sidebar uses.
function categoryTitle(id, repositoryURL) {
  var urls = [repositoryURL].concat(categoryRepoOrder);
  for (var i = 0; i < urls.length; i++) {
    var meta = categoryMeta[urls[i]];
    if (meta && meta.titles[id]) return meta.titles[id];
  }
  return id;
}

// Dotted-version comparison (a copy of DetailsPanel's versionHigher): true
// when newVer is higher. Cards only flag an update for a higher version.
function versionHigher(oldVer, newVer) {
  if (typeof oldVer !== 'string' || typeof newVer !== 'string') return false;
  var oldParts = oldVer.split('.');
  var newParts = newVer.split('.');
  for (var i = 0; i < newParts.length; i++) {
    var a = ~~newParts[i];
    var b = ~~oldParts[i];
    if (a > b) return true;
    if (a < b) return false;
  }
  return false;
}

function formatCount(n) {
  if (typeof n !== 'number') return '';
  if (n >= 1000000) return (Math.round(n / 100000) / 10) + 'M';
  if (n >= 1000) return (Math.round(n / 100) / 10) + 'k';
  return String(n);
}

// category id as a string, or null (third-party repositories may send
// anything there)
function packageCategory(model) {
  var c = model.get('category');
  return (typeof c === 'string' && c) ? c : null;
}

function packageDownloads(model) {
  var stats = model.get('stats');
  return (stats && typeof stats.downloads === 'number') ? stats.downloads : 0;
}

function packageRoot(model) {
  var manifest = model.get('manifest');
  return manifest ? manifest.rootRequired : undefined;
}

var RepoPackageModel = kind({
  kind: Model,
  name: "RepoPackageModel",
  primaryKey: "uid",
});

var NestedSource = kind({
  kind: Source,
  name: 'NestedSource',
  collection: null,
  // called once this repository has answered, successfully or not, or has
  // not answered within `timeout` ms (enyo's Ajax has no time limit of its
  // own); done(true) when it failed
  done: null,
  timeout: 20000,
  fetch: function (model, opts) {
    var self = this, finished = false, timer;
    var finish = function (failed) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (self.done) self.done(!!failed);
    };
    timer = setTimeout(function () {
      if (finished || self.released) return;
      console.warn('repository timed out:', self.collection.url);
      self.collection.errorCode = 'timeout';
      opts.error([], 'timeout');
      finish(true);
    }, this.timeout);
    console.info('NestedSource.fetch()', model, opts, this.collection);
    this.collection.fetch({
      success: function(col, _, result) {
        // answered after the time-out or after a newer load replaced this
        // one: enyo has already added the result, take it out again
        if (finished || self.released) { col.empty(); finish(); return; }
        console.info('nested success:', result, col);
        if (result.length === 1 && result[0].attributes.repository === null) {
          col.errorCode = '600';
          opts.error([], '600');
          finish(true);
        } else {
          opts.success(result);
          finish(false);
        }
      },
      error: function(col, state, next, errorCode) {
        if (finished || self.released) { finish(); return; }
        console.info('nested error:', arguments, this);
        col.errorCode = errorCode;
        opts.error([], errorCode);
        finish(true);
      },
    });
  },
});

var AppListItem = kind({
  name: 'AppListItem',
  kind: Item,
  classes: 'hbc-app-item',
  mixins: [Overlay.Support, Overlay.Selection],

  components: [
    {classes: 'hbc-app-icon-wrap', components: [
      {kind: MoonImage, name: 'img', classes: 'hbc-app-icon', sizing: 'contain'},
    ]},
    // Top-right corner: Moonstone's check icon when the app is installed on
    // this TV, or an "Update" badge when the repository has a newer version.
    {kind: Icon, name: 'installedBadge', icon: 'check', small: true, classes: 'hbc-installed-badge', showing: false},
    {name: 'updateBadge', classes: 'hbc-badge hbc-update-badge', content: 'Update', showing: false},
    {classes: 'hbc-app-text', components: [
      {name: 'caption', classes: 'hbc-app-title', kind: Marquee.Text},
      {name: 'description', classes: 'hbc-app-description', kind: Marquee.Text},
      {classes: 'hbc-app-meta', components: [
        // right-aligned on the downloads line, only visible while focused
        {name: 'rootBadge', tag: 'span', classes: 'hbc-badge hbc-root-badge', content: 'Requires root'},
        {name: 'meta', tag: 'span', classes: 'hbc-downloads'},
        {name: 'starsWrap', tag: 'span', classes: 'hbc-stars', components: [
          // Moonstone's own star icon
          {kind: Icon, icon: 'star', small: true, classes: 'hbc-star-icon'},
          {name: 'stars', tag: 'span'},
        ]},
      ]},
    ]},
  ],

  installed: false,
  updateAvailable: false,
  installedChanged: function () { this.updateStatus(); },
  updateAvailableChanged: function () { this.updateStatus(); },
  updateStatus: function () {
    var update = this.installed && this.updateAvailable;
    this.$.installedBadge.set('showing', this.installed && !update);
    this.$.updateBadge.set('showing', update);
    // the title makes room for the corner badge only when there is one
    this.addRemoveClass('hbc-installed', this.installed && !update);
    this.addRemoveClass('hbc-has-update', update);
  },

  bindings: [
    {from: 'model.title', to: '$.caption.content'},
    {from: 'model.iconUri', to: '$.img.src'},
    {from: 'model.installed', to: 'installed', transform: function (v) { return v === true; }},
    {from: 'model.updateAvailable', to: 'updateAvailable', transform: function (v) { return v === true; }},
    {from: 'model', to: '$.description.content', transform: function (model) {
      return model ? (model.get('shortDescription') || model.get('id')) : '';
    }},
    {from: 'model', to: '$.meta.content', transform: function (model) {
      var downloads = model ? packageDownloads(model) : 0;
      return downloads ? formatCount(downloads) : '';
    }},
    {from: 'model', to: '$.stars.content', transform: function (model) {
      var stats = model && model.get('stats');
      return (stats && typeof stats.stars === 'number') ? formatCount(stats.stars) || '0' : '';
    }},
    {from: 'model', to: '$.starsWrap.showing', transform: function (model) {
      var stats = model && model.get('stats');
      return !!stats && typeof stats.stars === 'number';
    }},
    {from: 'model', to: '$.rootBadge.showing', transform: function (model) {
      return !!model && packageRoot(model) === true;
    }},
  ]
});

// rootRequired as published in the package manifest: true, false or
// 'optional'. Anything else (or a missing manifest) is left unclassified.
function rootKey(model) {
  var value = packageRoot(model);
  if (value === true) return 'required';
  if (value === false) return 'no';
  if (value === 'optional') return 'optional';
  return null;
}

var rootFilters = [
  {value: 'any', label: 'All'},
  {value: 'required', label: 'Yes'},
  {value: 'no', label: 'No'},
  {value: 'optional', label: 'Optional'},
];

// Only fields every package in the repository API carries (stats is
// per-package optional; packages without it sort last).
var sortModes = [
  {value: 'name', label: 'Name'},
  {value: 'downloads', label: 'Downloads'},
];

// Sidebar entry: Moonstone's SelectableItem (its own selection indicator),
// with a count on the right.
var NavItem = kind({
  name: 'NavItem',
  kind: SelectableItem,
  classes: 'hbc-nav-item',
  published: {
    label: '',
    count: '',
    value: null,
  },
  components: [
    // count first: it floats right, the label takes the remaining width
    {name: 'count', classes: 'hbc-nav-count'},
    {name: 'label', classes: 'hbc-nav-label'},
  ],
  create: function () {
    this.inherited(arguments);
    this.labelChanged();
    this.countChanged();
  },
  labelChanged: function () { this.$.label.set('content', this.label); },
  countChanged: function () { this.$.count.set('content', this.count === '' ? '' : String(this.count)); },
});

module.exports = kind({
  name: 'BrowserPanel',
  kind: Panel,
  classes: 'hbc-browser-panel',
  title: 'Homebrew Channel',
  titleBelow: 'webosbrew.org',
  headerType: 'medium',
  headerComponents: [
    {kind: InputDecorator, classes: 'hbc-search', components: [
      {kind: Input, name: 'search', placeholder: 'Search apps', oninput: 'searchInput', dismissOnEnter: true},
      {kind: Icon, name: 'searchIcon', icon: 'search', small: true, ontap: 'clearSearch'},
    ]},
    {kind: IconButton, icon: 'rollforward', ontap: 'refresh'},
    {kind: IconButton, icon: 'gear', ontap: 'openSettings'},
  ],
  components: [
    {kind: Popup, name: 'errorPopup', content: 'An error occured while downloading some repositories.', modal: false, autoDismiss: true, allowBackKey: true},
    {kind: FittableColumns, classes: 'enyo-fill hbc-browser', components: [
      {kind: Scroller, name: 'sidebar', classes: 'hbc-sidebar', horizontal: 'hidden', components: [
        {kind: Divider, content: 'Categories'},
        {name: 'categoryList', ontap: 'categoryTap'},
        {kind: Divider, content: 'Root required', classes: 'hbc-sidebar-divider'},
        {kind: Group, name: 'rootOptions', highlander: true, ontap: 'rootTap'},
      ]},
      {kind: FittableRows, fit: true, classes: 'hbc-main', components: [
        // result count on the left, sort on the right
        {classes: 'hbc-results-bar', components: [
          {classes: 'hbc-results-right', components: [
            // Moonstone's ContextualPopupDecorator: a text button with a popup
            {kind: ContextualPopupDecorator, classes: 'hbc-sort', components: [
              {kind: Button, name: 'sortButton', small: true, minWidth: false, backgroundOpacity: 'translucent', content: 'Sort by: Name'},
              {kind: ContextualPopup, name: 'sortPopup', components: [
                {kind: Divider, content: 'Sort by'},
                {kind: Group, name: 'sortOptions', highlander: true, onActivate: 'sortActivated', components: sortModes.map(function (m, i) {
                  return {kind: NavItem, label: m.label, value: m.value, selected: i === 0};
                })},
              ]},
            ]},
          ]},
          {name: 'resultsHeader', classes: 'hbc-results-header'},
        ]},
        {fit: true, classes: 'hbc-list-wrap', components: [
          {kind: Spinner, name: 'spinner', content: 'Loading...', center: true, middle: true, classes: 'hbc-spinner'},
          {name: 'emptyState', classes: 'hbc-empty', showing: false, components: [
            {name: 'emptyTitle', classes: 'hbc-empty-title', content: 'No apps found'},
            {name: 'emptyHint', classes: 'hbc-empty-hint', content: 'Try another search or category.'},
          ]},
          {
            name: 'appList', selection: false, classes: 'enyo-fill', spacing: 24, minWidth: 420, minHeight: 126, kind: DataGridList,
            scrollerOptions: {kind: Scroller, vertical: 'scroll', horizontal: 'hidden', spotlightPagingControls: true},
            controlsPerPage: 36, // see setListCollection
            components: [{kind: AppListItem}],
            ontap: 'itemSelected',
            onSpotlightDown: 'listDown',
            onSpotlightUp: 'listUp',
          },
        ]},
      ]},
    ]},
    {kind: LunaService, name: 'updateStartupScript', service: 'luna://org.webosbrew.hbchannel.service', method: 'updateStartupScript'},
    {kind: LunaService, name: 'autostart', service: 'luna://org.webosbrew.hbchannel.service', method: 'autostart'},
    // Installed state: one listApps call; services without it (older Homebrew
    // Channel versions) are asked per package with getAppInfo instead.
    {kind: LunaService, name: 'listAppsCall', service: 'luna://org.webosbrew.hbchannel.service', method: 'listApps', onResponse: 'listAppsResponse', onError: 'listAppsError'},
    {kind: LunaService, name: 'installedCall', service: 'luna://org.webosbrew.hbchannel.service', method: 'getAppInfo', onResponse: 'installedResponse', onError: 'installedError'},
  ],

  query: '',
  category: 'all',
  rootFilter: 'any',
  sortMode: 'name',

  create: function () {
    this.inherited(arguments);
    var self = this;
    // arrow or OK keys pressed before the list appears: the user is already
    // navigating, so the startup focus handling leaves their focus alone
    this.earlyKeyHandler = function (ev) {
      var k = ev.keyCode;
      if ((k >= 37 && k <= 40) || k === 13 || k === 16777221) self.userNavigated = true;
    };
    // a Magic Remote click (e.g. into the search field) counts as well
    this.earlyPointerHandler = function () { self.userNavigated = true; };
    window.addEventListener('keydown', this.earlyKeyHandler, true);
    window.addEventListener('mousedown', this.earlyPointerHandler, true);
    this.refresh();

    this.$.updateStartupScript.send({});
    this.$.autostart.send({});
  },

  transitionFinished: function (evt) {
    if (!evt.isOffscreen) {
      console.info('transitionFinished:', evt);
      // Coming back from a details page the list stays as it was (scroll
      // position and focus included); only the installed/update state is
      // re-checked, since an app may have been installed or removed. The
      // repositories are only reloaded when Settings changed which ones to use,
      // when the last load brought nothing (e.g. no network yet at start-up),
      // or with the refresh button.
      var repos = ConfigUtils.getRepositories();
      var sameRepos = this.repositoryURLs && repos.join('\n') === this.repositoryURLs.join('\n');
      if (sameRepos && this.repository && (this.loading || this.repository.length)) {
        if (!this.loading) this.checkInstalled();
      } else {
        this.refresh();
      }
    }
  },

  refresh: function () {
    console.info('refresh');

    this.loadRepositories(ConfigUtils.getRepositories());
  },

  loadRepositories: function (repos) {
    console.info('Loading from:', repos);
    var self = this;
    var generation = this.loadGeneration = (this.loadGeneration || 0) + 1;
    var pending = repos.length;
    this.repositoryURLs = repos;
    this.releaseRepository();
    this.loadCategories(repos);
    this.startLoading();
    if (repos.length === 0) {
      this.set('repository', new Collection([]));
      this.finishLoading();
    } else {
      this.set('repository', new Collection({
        model: RepoPackageModel,
        source: repos.map(function (url) {
          return new NestedSource({
            // Count answers ourselves: enyo leaves a collection "busy" for
            // good once one of its sources has failed.
            done: function (failed) {
              if (generation !== self.loadGeneration) return;
              if (failed) self.showRepositoryErrors();
              if (--pending === 0) self.finishLoading();
            },
            collection: new Collection({
              model: RepoPackageModel,
              url: url,
              source: new AjaxSource(),
              options: {parse: true},
              parse: function (data) {
                try {
                  if (data && data.packages) {
                    data.packages.forEach(function (element) {
                      // the installed/update state is ours (from the TV), not
                      // the repository's to set
                      delete element.installed;
                      delete element.updateAvailable;
                      element.uid = element.id + '|' + url;
                      element.repository = url;
                      element.official = url === ConfigUtils.repositoryBaseURL;
                    });
                    return data.packages;
                  }
                } catch (err) { console.warn('parsing failed', err, arguments, this); }

                // This is very dirty. We don't have a way of indicating an
                // invalid repository to NestedResource. Since uid is generated
                // by our code, let's just assume `null` uid is an indicator of
                // a failed parse...
                return [{repository: null}];
              },
            }),
          });
        }),
      }));
      this.repository.fetch();
    }
  },

  loadCategories: function (repos) {
    var self = this;
    var generation = this.categoryGeneration = (this.categoryGeneration || 0) + 1;
    categoryMeta = {};
    categoryRepoOrder = officialFirst(repos);
    repos.forEach(function (url) {
      var request = new Ajax({url: resolveURL('categories.json', url)});
      request.response(function (sender, data) {
        if (generation !== self.categoryGeneration) return;
        if (!data || !data.categories || !data.categories.forEach) return;
        var meta = {titles: Object.create(null), order: []};
        data.categories.forEach(function (cat) {
          if (cat && typeof cat.id === 'string' && cat.id) {
            meta.order.push(cat.id);
            if (typeof cat.title === 'string' && cat.title) meta.titles[cat.id] = cat.title;
          }
        });
        categoryMeta[url] = meta;
        // titles/order only affect the sidebar; leave the result list (and its
        // scroll position and focus) alone
        if (self.repository && !self.loading) self.applyFilters(true);
      });
      // Not every repository publishes categories.json; that's fine.
      request.error(function () { return true; });
      request.go();
    });
  },

  // The store hands every load the same model instances; empty the previous
  // load's collections so their listeners on those models go too.
  releaseRepository: function () {
    var previous = this.repository;
    if (!previous) return;
    if (previous.source && previous.source.forEach) {
      previous.source.forEach(function (src) {
        if (!src) return;
        src.released = true;
        if (src.collection) src.collection.empty();
      });
    }
    previous.empty();
  },

  // Every failed repository so far (enyo's collection status only changes on
  // the first failure, so it can't drive this).
  showRepositoryErrors: function () {
    var sources = (this.repository && this.repository.source) || [];
    var statusList = sources.filter(function (s) {
      return s.collection && s.collection.errorCode !== undefined;
    }).map(function (s) {
      return s.collection.url + ' (' + s.collection.errorCode + ')';
    }).join(', ');
    this.$.errorPopup.set('content', 'An error occured while downloading some repositories:\n' + statusList);
    this.$.errorPopup.show();
  },

  // While (re)loading show only Moonstone's spinner. The old cards go (so
  // the remote can't land on invisible ones) and the new list renders behind
  // the spinner, which goes once the first cards are actually there.
  startLoading: function () {
    this.loading = true;
    this.$.errorPopup.hide();
    this.revealJob = (this.revealJob || 0) + 1;
    this.$.spinner.set('showing', true);
    this.setListCollection(new Collection([]));
    this.$.appList.addClass('hbc-list-loading');
    this.$.resultsHeader.addClass('hbc-list-loading');
    this.$.resultsHeader.set('content', '');
    this.$.emptyState.set('showing', false);
  },

  finishLoading: function () {
    this.loading = false;
    this.applyFilters();
    this.revealWhenRendered();
    this.checkInstalled();
  },

  // Hand the grid a new collection and release the previous one (its
  // listeners on the shared models), without destroying those models.
  setListCollection: function (collection) {
    var list = this.$.appList;
    var previous = list.collection;
    // The list keeps two pages of cards and rebuilds a whole page at once when
    // scrolling needs a third, which stalls a TV for a quarter of a second. Up
    // to 150 apps, make the pages large enough for two to hold them all.
    var columns = list.columns || 3;
    var half = Math.ceil(collection.length / 2 / columns) * columns;
    list.controlsPerPage = collection.length <= 150 ? Math.max(12 * columns, half) : 12 * columns;
    list.set('collection', collection);
    if (previous && previous !== collection) previous.empty();
  },

  // Up and down go to the card one row away. Spotlight would find the same one
  // by measuring every card on each key press, which is slow on a TV. It still
  // handles the edges of the list.
  listDown: function (sender, ev) { return this.spotRow(ev.originator, 1); },
  listUp: function (sender, ev) { return this.spotRow(ev.originator, -1); },
  spotRow: function (item, direction) {
    if (!(item instanceof AppListItem)) return false;
    var list = this.$.appList;
    var index = item.index + direction * list.columns;
    if (index < 0 || index >= list.collection.length) return false;
    var next = list.childForIndex(index);
    return !!next && Spotlight.spot(next);
  },

  revealWhenRendered: function () {
    var self = this, job = this.revealJob, tries = 0;
    var check = function () {
      if (job !== self.revealJob) return;
      var list = self.$.appList;
      var empty = !list.collection || !list.collection.length;
      var first = null;
      // childForIndex throws until the list has set up its pages
      try { first = empty ? null : list.childForIndex(0); } catch (e) { first = null; }
      if (empty || (first && first.hasNode()) || ++tries > 100) {
        list.removeClass('hbc-list-loading');
        self.$.resultsHeader.removeClass('hbc-list-loading');
        self.$.spinner.set('showing', false);
        self.startupFocus();
      } else {
        setTimeout(check, 30);
      }
    };
    check();
  },

  // On a cold start nothing has focus; the first arrow key focuses the first
  // result instead of whatever Spotlight picked (the search field).
  isActivePanel: function () {
    var p = this.parent;
    while (p && typeof p.getActive !== 'function') p = p.parent;
    return !p || p.getActive() === this;
  },

  startupFocus: function () {
    if (this.startupFocusDone) return;
    this.startupFocusDone = true;
    var self = this;
    window.removeEventListener('keydown', this.earlyKeyHandler, true);
    window.removeEventListener('mousedown', this.earlyPointerHandler, true);
    if (this.userNavigated) return;
    // e.g. a launch that opens Settings directly: leave its focus alone
    if (this.isActivePanel()) Spotlight.unspot();
    // Spotlight's "last control" changes once the Magic Remote pointer has
    // been on something; from then on the arrows resume from there, as usual.
    var startLast = Spotlight.getLastControl();
    this.firstKeyHandler = function (ev) {
      var arrow = ev.keyCode >= 37 && ev.keyCode <= 40;
      if (!arrow || !self.isActivePanel()) return;
      window.removeEventListener('keydown', self.firstKeyHandler, true);
      self.userNavigated = true;
      var current = Spotlight.getCurrent();
      if (current && Spotlight.isSpottable(current)) return;
      if (Spotlight.getLastControl() !== startLast) return;
      var first = null;
      try { first = self.$.appList.childForIndex(0); } catch (e) { first = null; }
      if (first) {
        ev.preventDefault();
        ev.stopPropagation();
        // the repository error popup captures focus and would swallow this
        if (self.$.errorPopup.showing) self.$.errorPopup.hide();
        Spotlight.setPointerMode(false);
        Spotlight.spot(first);
      }
    };
    window.addEventListener('keydown', this.firstKeyHandler, true);
  },

  // Ask the service which packages are installed (one listApps call; older
  // services per package, a few at a time) and mark their models; cards show
  // a check in their top-right corner for those.
  checkInstalled: function () {
    if (!window.PalmSystem) return;
    this.installedGeneration = (this.installedGeneration || 0) + 1;
    // listApps is tried every time: right after a Homebrew Channel update the
    // old service may still be the one answering
    var request = this.$.listAppsCall.send({});
    request.generation = this.installedGeneration;
  },

  listAppsResponse: function (sender, msg) {
    if (!msg.originator || msg.originator.generation !== this.installedGeneration) return true;
    if (!msg.apps) return this.listAppsError(sender, msg);
    var versions = {};
    msg.apps.forEach(function (app) { versions[app.id] = app.version; });
    this.allPackages().forEach(function (m) {
      var installed = Object.prototype.hasOwnProperty.call(versions, m.get('id'));
      var manifest = m.get('manifest');
      m.set('updateAvailable', installed && versionHigher(versions[m.get('id')], manifest && manifest.version));
      m.set('installed', installed);
    });
    return true;
  },

  listAppsError: function (sender, msg) {
    if (!msg.originator || msg.originator.generation !== this.installedGeneration) return true;
    // Older services don't have listApps: ask them per package instead. Any
    // other failure (service down) would fail per package just the same.
    if (/unknown method/i.test(msg.errorText || '')) this.checkInstalledEach();
    return true;
  },

  checkInstalledEach: function () {
    var ids = [];
    this.allPackages().forEach(function (m) {
      if (ids.indexOf(m.get('id')) === -1) ids.push(m.get('id'));
    });
    this.installedQueue = ids;
    for (var i = 0; i < 4; i++) this.nextInstalledCheck();
  },

  nextInstalledCheck: function () {
    if (!this.installedQueue || !this.installedQueue.length) return;
    var id = this.installedQueue.shift();
    var request = this.$.installedCall.send({id: id});
    request.appId = id;
    request.generation = this.installedGeneration;
  },

  markInstalled: function (request, appInfo) {
    // an answer from an older round neither counts nor frees a slot in the
    // current round's four
    if (!request || request.generation !== this.installedGeneration) return;
    this.allPackages().forEach(function (m) {
      if (m.get('id') !== request.appId) return;
      // Update available: the repository's version (from the package's
      // manifest) is higher than the installed one.
      var manifest = m.get('manifest');
      var latest = manifest && manifest.version;
      m.set('updateAvailable', !!appInfo && versionHigher(appInfo.version, latest));
      m.set('installed', !!appInfo);
    });
    this.nextInstalledCheck();
  },

  installedResponse: function (sender, msg) {
    this.markInstalled(msg.originator, msg.appInfo || null);
    return true;
  },

  installedError: function (sender, msg) {
    this.markInstalled(msg.originator, null);
    return true;
  },

  allPackages: function () {
    if (!this.repository) return [];
    return this.repository.filter(function (m) { return !!m.get('id'); });
  },

  matchesQuery: function (model, q) {
    if (!q) return true;
    var haystack = [model.get('title'), model.get('id'), model.get('shortDescription')].join(' ').toLowerCase();
    return haystack.indexOf(q) !== -1;
  },

  applyFilters: function (sidebarOnly) {
    // While loading the data is partial: leave the chosen category, root
    // filter and search as they are; finishLoading applies them.
    if (this.loading) return;
    var self = this;
    var q = (this.query || '').toLowerCase().trim();
    var searched = this.allPackages().filter(function (m) { return self.matchesQuery(m, q); });

    // Which options exist comes from all packages, unfiltered: an option only
    // disappears when no package has it at all. Counts follow the search and
    // the other filter, and may be 0.
    var all = this.allPackages();
    var allCategories = Object.create(null);
    var allRootKeys = Object.create(null);
    all.forEach(function (m) {
      if (packageCategory(m)) allCategories[packageCategory(m)] = true;
      if (rootKey(m)) allRootKeys[rootKey(m)] = true;
    });

    // A selected category or root value that no package has any more (e.g.
    // its repository was removed) falls back to All before filtering.
    if (this.category !== 'all' && !allCategories[this.category]) this.category = 'all';
    if (this.rootFilter !== 'any' && !allRootKeys[this.rootFilter]) this.rootFilter = 'any';

    var cat = this.category;
    var root = this.rootFilter;
    var inCategory = function (m) { return cat === 'all' || packageCategory(m) === cat; };
    var inRoot = function (m) { return root === 'any' || rootKey(m) === root; };

    var rootMatched = searched.filter(inRoot);
    var counts = Object.create(null);
    rootMatched.forEach(function (m) {
      var c = packageCategory(m);
      if (c) counts[c] = (counts[c] || 0) + 1;
    });
    this.renderCategories(Object.keys(allCategories), counts, rootMatched.length);

    var catMatched = searched.filter(inCategory);
    var rootCounts = Object.create(null);
    catMatched.forEach(function (m) {
      var k = rootKey(m);
      if (k) rootCounts[k] = (rootCounts[k] || 0) + 1;
    });
    this.renderRootFilters(allRootKeys, rootCounts, catMatched.length);
    if (sidebarOnly) return;

    var list = catMatched.filter(inRoot);

    // Stable, predictable ordering (previously depended on which repository
    // happened to answer first).
    var byTitle = function (a, b) {
      var ta = String(a.get('title') || '').toLowerCase();
      var tb = String(b.get('title') || '').toLowerCase();
      return ta < tb ? -1 : ta > tb ? 1 : 0;
    };
    if (this.sortMode === 'downloads') {
      list.sort(function (a, b) { return (packageDownloads(b) - packageDownloads(a)) || byTitle(a, b); });
    } else {
      list.sort(byTitle);
    }

    this.setListCollection(new Collection(list));

    var busy = this.loading;
    this.$.resultsHeader.set('content', busy ? '' : list.length + (list.length === 1 ? ' result' : ' results'));
    this.$.emptyState.set('showing', !busy && list.length === 0);
    this.$.searchIcon.set('icon', q ? 'closex' : 'search');
    this.$.searchIcon.addRemoveClass('hbc-search-clear', !!q);
    if (q) {
      this.$.emptyTitle.set('content', 'No apps match \u201c' + this.query.trim() + '\u201d');
    } else {
      this.$.emptyTitle.set('content', 'No apps found');
    }
  },

  renderCategories: function (available, counts, total) {
    // Keep the order the repositories publish in categories.json (official
    // repository first); categories no repository describes go last.
    var cats = [];
    officialFirst(this.repositoryURLs || []).forEach(function (url) {
      var meta = categoryMeta[url];
      if (!meta) return;
      meta.order.forEach(function (id) {
        if (available.indexOf(id) !== -1 && cats.indexOf(id) === -1) cats.push(id);
      });
    });
    available.slice().sort().forEach(function (id) {
      if (cats.indexOf(id) === -1) cats.push(id);
    });
    var wanted = cats.map(function (c) { return c + '=' + categoryTitle(c); }).join(',');
    if (this.renderedCategories !== wanted) {
      this.renderedCategories = wanted;
      // the list is rebuilt (e.g. a late categories.json brings titles or
      // order): keep 5-way focus on the same category
      var focusedValue = this.focusedNavValue(this.$.categoryList);
      this.$.categoryList.destroyClientControls();
      this.$.categoryList.createComponent({kind: NavItem, label: 'All apps', value: 'all', owner: this});
      cats.forEach(function (c) {
        this.$.categoryList.createComponent({kind: NavItem, label: categoryTitle(c), value: c, owner: this});
      }, this);
      this.$.categoryList.render();
      this.respotNavValue(this.$.categoryList, focusedValue);
    }
    var category = this.category;
    this.$.categoryList.getClientControls().forEach(function (item) {
      item.set('count', item.value === 'all' ? total : (counts[item.value] || 0));
      item.set('selected', item.value === category);
    });
  },

  // The value of the sidebar item in `list` that has 5-way focus, if any.
  focusedNavValue: function (list) {
    var focused = Spotlight.getCurrent();
    while (focused && !(focused instanceof NavItem)) focused = focused.parent;
    return focused && focused.parent === list ? focused.value : undefined;
  },

  respotNavValue: function (list, value) {
    if (value === undefined) return;
    list.getClientControls().some(function (item) {
      if (item.value !== value) return false;
      Spotlight.spot(item);
      return true;
    });
  },

  renderRootFilters: function (available, counts, total) {
    // Offer the rootRequired values that packages publish at all.
    var present = rootFilters.filter(function (f) { return f.value === 'any' || available[f.value]; });
    var wanted = present.map(function (f) { return f.value; }).join(',');
    var list = this.$.rootOptions;
    if (this.renderedRootFilters !== wanted) {
      this.renderedRootFilters = wanted;
      var focusedValue = this.focusedNavValue(list);
      list.destroyClientControls();
      present.forEach(function (f) {
        list.createComponent({kind: NavItem, label: f.label, value: f.value, owner: this});
      }, this);
      if (list.hasNode()) list.render();
      this.respotNavValue(list, focusedValue);
    }
    var current = this.rootFilter;
    list.getClientControls().forEach(function (item) {
      item.set('count', item.value === 'any' ? total : (counts[item.value] || 0));
      item.set('selected', item.value === current);
    });
  },

  rootTap: function (sender, ev) {
    var item = ev.originator;
    while (item && !(item instanceof NavItem)) item = item.parent;
    if (!item) return;
    if (item.value !== this.rootFilter) {
      this.rootFilter = item.value;
      this.applyFilters();
    } else {
      item.set('selected', true);
    }
    return true;
  },

  sortActivated: function (sender, ev) {
    var item = ev.originator;
    if (!(item instanceof NavItem) || !item.selected || item.value === this.sortMode) return;
    this.sortMode = item.value;
    this.$.sortButton.set('content', 'Sort by: ' + item.label);
    this.$.sortPopup.hide();
    this.applyFilters();
    return true;
  },

  clearSearch: function () {
    if (!this.query) return;
    this.$.search.set('value', '');
    this.query = '';
    this.applyFilters();
    return true;
  },

  searchInput: function (sender) {
    var self = this;
    this.query = sender.get('value');
    if (this.searchTimer) clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(function () { self.applyFilters(); }, 150);
  },

  categoryTap: function (sender, ev) {
    var item = ev.originator;
    while (item && !(item instanceof NavItem)) item = item.parent;
    if (!item || item.value === null) return;
    this.category = item.value;
    // only one selected category, also while loading (when applyFilters
    // leaves the sidebar alone)
    this.$.categoryList.getClientControls().forEach(function (c) {
      c.set('selected', c.value === item.value);
    });
    this.applyFilters();
    return true;
  },

  events: {
    onRequestPushPanel: ''
  },
  itemSelected: function (sender, ev) {
    if (ev.model) {
      this.doRequestPushPanel({panel: {
        kind: DetailsPanel,
        model: ev.model,
        repositoryURL: ev.model.get('repository'),
        categoryTitle: packageCategory(ev.model) ? categoryTitle(packageCategory(ev.model), ev.model.get('repository')) : null,
      }});
    }
  },
  openSettings: function (sender, ev) {
    this.doRequestPushPanel({
      panel: {
        kind: SettingsPanel,
      }
    });
  },
});

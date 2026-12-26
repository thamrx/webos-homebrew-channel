var
  kind = require('enyo/kind'),
  Panel = require('moonstone/Panel'),
  AjaxSource = require('enyo/AjaxSource'),
  Spinner = require('moonstone/Spinner'),
  Popup = require('moonstone/Popup'),
  IconButton = require('moonstone/IconButton'),
  Icon = require('moonstone/Icon'),
  Divider = require('moonstone/Divider'),
  Item = require('moonstone/Item'),
  MoonImage = require('moonstone/Image'),
  Model = require('enyo/Model'),
  States = require('enyo/States'),
  Button = require('moonstone/Button'),
  ProgressButton = require('moonstone/ProgressButton'),
  Marquee = require('moonstone/Marquee'),
  MarqueeText = Marquee.Text,
  BodyText = require('moonstone/BodyText'),
  LunaService = require('enyo-webos/LunaService'),
  Spotlight = require('spotlight'),
  Signals = require('enyo/Signals'),
  Scroller = require('moonstone/Scroller'),
  LabeledTextItem = require('moonstone/LabeledTextItem'),
  FittableRows = require('layout/FittableRows'),
  FittableColumns = require('layout/FittableColumns'),
  sanitizeDescription = require('../sanitize-description'),
  Dom = require('enyo/dom'),
  resolveURL = require('../baseurl').resolveURL,
  parseURL = require('../baseurl').parseURL;

function versionHigher(oldVer, newVer) {
  if (typeof oldVer !== 'string' || typeof newVer !== 'string') return false

  var oldParts = oldVer.split('.')
  var newParts = newVer.split('.')
  for (var i = 0; i < newParts.length; i++) {
    var a = ~~newParts[i] // parse int
    var b = ~~oldParts[i] // parse int
    if (a > b) return true
    if (a < b) return false
  }
  return false
}

function textOrEmpty(v) {
  return typeof v === 'string' ? v : '';
}

// The image viewer: a Moonstone Popup that, unlike the stock one, never closes
// itself because Spotlight tries to focus something behind it (which happens
// when the Magic Remote pointer shows and hides again). Back or the close
// button close it. (enyo only routes focus aimed outside the popup here.)
var ImageViewerPopup = kind({
  name: 'ImageViewerPopup',
  kind: Popup,
  capturedFocus: function () {
    return true;
  },
});

// 1234567 -> 1,234,567. The first toLocaleString() of a session takes a TV
// some 80 ms, right when the page opens.
function withCommas(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function formatBytes(n) {
  if (typeof n !== 'number' || !n) return '';
  if (n >= 1048576) return (Math.round(n / 104857.6) / 10) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' kB';
}

// Compact label/value row for the information table.
var InfoRow = kind({
  name: 'InfoRow',
  classes: 'hbc-info-row',
  published: {
    label: '',
    text: '',
  },
  components: [
    {name: 'label', classes: 'hbc-info-label'},
    {name: 'text', kind: MarqueeText, classes: 'hbc-info-value'},
  ],
  create: function () {
    this.inherited(arguments);
    this.labelChanged();
    this.textChanged();
  },
  labelChanged: function () { this.$.label.set('content', this.label); },
  // Rows without data from the repository are hidden rather than guessed.
  textChanged: function () {
    this.$.text.set('content', this.text);
    this.set('showing', this.text !== '' && this.text !== null && this.text !== undefined);
    this.bubble('onInfoRowChanged');
  },
});

// One screenshot from the repository's `screenshots` field: a focusable
// thumbnail (remote and pointer) that opens the full-screen viewer.
var ScreenshotItem = kind({
  name: 'ScreenshotItem',
  classes: 'hbc-shot',
  spotlight: true,
  published: {
    shot: null,
    index: 0,
  },
  components: [
    {kind: MoonImage, name: 'image', classes: 'hbc-shot-image', sizing: 'contain'},
  ],
  handlers: {
    onSpotlightFocused: 'spotFocused',
  },
  // Keep the focused screenshot in view, the way Moonstone's own Button and
  // GridListImageItem ask their Scroller to.
  spotFocused: function (sender, ev) {
    if (ev.originator === this) this.bubble('onRequestScrollIntoView');
  },
  create: function () {
    this.inherited(arguments);
    var shot = this.shot || {};
    this.$.image.set('src', shot.url);
    if (textOrEmpty(shot.caption)) this.setAttribute('title', shot.caption);
    // Reserve the box from the published size (as repogen does), 7.5rem high.
    if (typeof shot.width === 'number' && typeof shot.height === 'number' && shot.width > 0 && shot.height > 0) {
      this.applyStyle('width', (7.5 * shot.width / shot.height) + 'rem');
    }
  },
});

// Rows whose long values scroll by themselves (Moonstone marquee), as one
// group: all overflowing values start together and restart together.
var MarqueeInfoGroup = kind({
  name: 'MarqueeInfoGroup',
  mixins: [Marquee.Support],
  marqueeOnSpotlight: false,
  marqueeOnRender: true,
  handlers: {
    onInfoRowChanged: 'restartMarquee',
  },
  restartMarquee: function () {
    if (this.hasNode()) {
      this.stopMarquee();
      this.startMarquee();
    }
    return true;
  },
});

module.exports = kind({
  name: 'DetailsPanel',
  kind: Panel,
  title: '',
  titleBelow: '',
  headerType: 'medium',
  handlers: {
    onSpotlightKeyUp: 'onKeyUp',
    onSpotlightDown: 'sideDown',
  },
  components: [
    {kind: Spinner, name: 'spinner', content: 'Loading...', center: true, middle: true},
    {kind: Popup, name: 'errorPopup', content: 'An error occured while loading app info.', modal: false, autoDismiss: true, allowBackKey: true, allowHtml: true},
    {
      kind: FittableColumns,
      classes: 'enyo-fill',
      components: [
        {name: 'side', classes: 'hbc-details-side', components: [
          {classes: 'hbc-details-hero', components: [
            {kind: MoonImage, name: 'appIcon', classes: 'hbc-details-icon', sizing: 'contain'},
          ]},
          {
            name: 'installButton', kind: ProgressButton, content: 'Install', progress: 0,
            classes: 'full-button',
            minWidth: false,
            ontap: 'installApp',
            disabled: true,
          },
          {classes: 'hbc-details-actions', components: [
            {
              name: 'launchButton', kind: Button, content: 'Launch',
              classes: 'half-button',
              minWidth: false,
              small: true,
              ontap: 'launchApp',
              disabled: true,
            },
            {
              name: 'uninstallButton', kind: Button, content: 'Uninstall',
              classes: 'half-button',
              minWidth: false,
              ontap: 'uninstallApp',
              disabled: true,
              small: true,
            },
          ]},
          {kind: Divider, content: 'Information', classes: 'hbc-details-divider'},
          {classes: 'hbc-info-table', components: [
            {kind: InfoRow, name: 'version', label: 'Version'},
            {kind: InfoRow, name: 'size', label: 'Download size'},
            {kind: InfoRow, name: 'category', label: 'Category'},
            {kind: InfoRow, name: 'downloads', label: 'Downloads'},
            {kind: InfoRow, name: 'stars', label: 'Stars'},
            {kind: InfoRow, name: 'requires', label: 'webOS release'},
            {kind: InfoRow, name: 'rootRequired', label: 'Root required'},
            {kind: MarqueeInfoGroup, components: [
              {kind: InfoRow, name: 'packageId', label: 'Package ID'},
              {kind: InfoRow, name: 'source', label: 'Repository'},
            ]},
          ]},
        ]},

        {kind: FittableRows, fit: true, components: [
          {name: 'screenshotsSection', showing: false, components: [
            {kind: Divider, content: 'Screenshots'},
            {kind: Scroller, name: 'screenshotsScroller', classes: 'hbc-shots', vertical: 'hidden', horizontal: 'auto', spotlightPagingControls: false, components: [
              {name: 'screenshotsList', classes: 'hbc-shots-list', ontap: 'screenshotTapped'},
            ]},
          ]},
          {kind: Divider, content: 'About this app'},
          {fit: true,
            kind: Scroller,
            name: 'descriptionScroller',
            horizontal: 'hidden',
            spotlightPagingControls: true,
            components: [
              {
                name: 'appDescription',
                kind: BodyText,
                classes: 'app-description',
                content: 'No description provided for this package',
                allowHtml: true,
                spotlight: true,
                // with the remote, up/down scroll the text in steps; focus
                // only moves on once the top or bottom is reached
                onSpotlightDown: 'descriptionDown',
                onSpotlightUp: 'descriptionUp',
              },
              {
                kind: LabeledTextItem,
                label: 'Project page',
                name: 'projectPage',
                text: 'unknown',
                disabled: true,
                ontap: 'openProjectPage',
              },
            ],
          },
        ]}
      ]
    },

    // pointer shown/hidden: the viewer's buttons are focusable only under the
    // Magic Remote pointer
    {kind: Signals, onSpotlightModeChanged: 'spotlightModeChanged'},
    {
      kind: LunaService,
      name: 'appInfoCall',
      service: 'luna://org.webosbrew.hbchannel.service',
      method: 'getAppInfo',
      onResponse: 'onAppInfoResponse',
      onError: 'onAppInfoError',
    },
    {
      kind: LunaService,
      name: 'installCall',
      service: 'luna://org.webosbrew.hbchannel.service',
      method: 'install',
      onResponse: 'onInstallResponse',
      onError: 'onInstallError',
      subscribe: true,
    },
    {
      kind: LunaService,
      name: 'uninstallCall',
      service: 'luna://org.webosbrew.hbchannel.service',
      method: 'uninstall',
      onResponse: 'onUninstallResponse',
      onError: 'onUninstallError',
    },
    {
      kind: LunaService,
      name: 'launchCall',
      service: 'luna://com.webos.applicationManager',
      method: 'launch',
      onResponse: 'onLaunchResponse',
      onError: 'onLaunchError',
    },
  ],
  bindings: [
    // This is model passed when launching the view
    {from: 'model.iconUri', to: '$.appIcon.src'},
    {from: 'model.screenshots', to: 'screenshots'},
    // the package id lives in the table (Package ID / Repository rows)
    {from: 'model.id', to: '$.packageId.text'},
    {from: 'model.title', to: 'title', transform: function (t) {
      return textOrEmpty(t) || this.model.get('id');
    }},
    {from: 'model.shortDescription', to: 'titleBelow'},
    {from: 'model.category', to: '$.category.text', transform: function (c) {
      // Title as published in the repository's categories.json, else the raw id.
      return this.categoryTitle || textOrEmpty(c);
    }},
    {from: 'model.stats', to: '$.downloads.text', transform: function (stats) {
      return (stats && typeof stats.downloads === 'number') ? withCommas(stats.downloads) : '';
    }},
    {from: 'model.stats', to: '$.stars.text', transform: function (stats) {
      return (stats && typeof stats.stars === 'number') ? withCommas(stats.stars) : '';
    }},
    {from: 'model.requirements', to: '$.requires.text', transform: function (req) {
      return (req && req.webosRelease) ? req.webosRelease : '';
    }},
    {from: 'model.repository', to: '$.source.text', transform: function (url) {
      return url ? (parseURL(url).authority || url) : '';
    }},
    {from: 'packageInfo.ipkSize', to: '$.size.text', transform: formatBytes},

    // This is data loaded from the web service
    // the repository's title (as on the card); the manifest's only when the
    // repository gives none
    {from: 'packageInfo.title', to: 'title', transform: function (t) {
      return textOrEmpty(this.model.get('title')) || textOrEmpty(t) || this.model.get('id');
    }},
    {from: 'descriptionModel.content', to: '$.appDescription.content', transform: function (description) {
      return '<div class="rich-description">' + sanitizeDescription(this.withoutScreenshots(description)) + '</div>';
    }},

    {from: 'packageInfo.version', to: '$.version.text', transform: 'version'},
    {from: 'appInfo', to: '$.version.text', transform: 'version'},

    {from: 'packageInfo.sourceUrl', to: '$.projectPage.text'},
    {
      from: 'packageInfo.sourceUrl', to: '$.projectPage.disabled', transform: function (v) {
        return v instanceof String && v.trim().length
      }
    },
    {
      from: 'packageInfo.rootRequired', to: '$.rootRequired.text', transform: function (value) {
        return value === true ? 'Yes' : value === false ? 'No' : value === 'optional' ? 'Optional' : 'unknown';
      }
    },

    {
      from: 'packageInfo.status', to: '$.spinner.showing', transform: function (value) {
        return this.packageInfo.isBusy();
      }
    },
    {
      from: 'packageInfo.status', to: '$.errorPopup.showing', transform: function (value) {
        return this.packageInfo.isError();
      }
    },

    {
      from: 'appInfo', to: '$.installButton.content', transform: function (value) {
        if (!value) {
          return 'Install';
        } else {
          return 'Update';
        }
      },
    },

    {from: 'appInfo', to: '$.installButton.disabled', transform: 'installDisabled'},
    {from: 'packageInfo.status', to: '$.installButton.disabled', transform: 'installDisabled'},

    {
      from: 'appInfo', to: '$.launchButton.disabled', transform: function (value) {
        return !value || this.model.get('id') == 'org.webosbrew.hbchannel';
      },
    },
    {
      from: 'appInfo', to: '$.uninstallButton.disabled', transform: function (value) {
        return !value || this.model.get('id') == 'org.webosbrew.hbchannel';
      },
    },
  ],

  appInfo: undefined,

  screenshots: null,
  validScreenshots: function () {
    // third-party repositories may publish anything here
    return (Array.isArray(this.screenshots) ? this.screenshots : [])
      .filter(function (s) { return s && typeof s.url === 'string' && s.url; });
  },

  // The section takes its place right away; the thumbnails follow once the
  // page has slid in, as loading them would make that animation stutter.
  screenshotsChanged: function () {
    this.$.screenshotsSection.set('showing', this.validScreenshots().length > 0);
    if (this.settled) this.renderScreenshots();
  },

  renderScreenshots: function () {
    if (this.destroyed) return;
    this.$.screenshotsList.destroyClientControls();
    this.validScreenshots().forEach(function (shot, i) {
      this.$.screenshotsList.createComponent({kind: ScreenshotItem, shot: shot, index: i, owner: this});
    }, this);
    if (this.$.screenshotsList.hasNode()) this.$.screenshotsList.render();
    this.$.screenshotsScroller.resize();
  },

  screenshotTapped: function (sender, ev) {
    var item = ev.originator;
    while (item && !(item instanceof ScreenshotItem)) item = item.parent;
    if (!item) return;
    var shots = this.validScreenshots();
    this.viewerSources = shots.map(function (s) { return s.url; });
    this.viewerCaptions = shots.map(function (s) { return textOrEmpty(s.caption); });
    this.showViewerImage(item.index);
    this.viewerOrigin = item;
    this.openViewer();
    return true;
  },

  // Back on the remote: focus returns to the screenshot the viewer came from.
  viewerClosed: function () {
    var origin = this.viewerOrigin;
    this.viewerOrigin = null;
    if (origin && !origin.destroyed && !Spotlight.getPointerMode()) Spotlight.spot(origin);
  },

  scrollDescription: function (direction) {
    var scroller = this.$.descriptionScroller;
    // the content may have changed size since the Scroller last measured
    scroller.resize();
    var b = scroller.getScrollBounds();
    var maxTop = Math.max(0, b.height - b.clientHeight);
    var top = scroller.getScrollTop();
    if ((direction > 0 && top >= maxTop - 1) || (direction < 0 && top <= 0)) return false;
    var step = Math.round(b.clientHeight * 0.6);
    scroller.scrollTo(0, Math.max(0, Math.min(maxTop, top + direction * step)), true);
    return true;
  },

  // Down on the lowest button of the left column: nothing is focusable below
  // it, so Spotlight would not move at all. Go on to the right-hand column
  // instead: the screenshots, or else the description, which then scrolls
  // with further Down presses.
  sideDown: function (sender, ev) {
    var origin = ev.originator;
    if (!origin || !origin.isDescendantOf || !origin.isDescendantOf(this.$.side)) return false;
    if (Spotlight.NearestNeighbor.getNearestNeighbor('DOWN', origin)) return false;
    var shots = this.$.screenshotsSection.showing && this.$.screenshotsList.getControls();
    Spotlight.spot(shots && shots.length ? shots[0] : this.$.appDescription);
    return true;
  },

  descriptionDown: function (sender, ev) {
    return ev.originator === this.$.appDescription ? this.scrollDescription(1) : false;
  },

  descriptionUp: function (sender, ev) {
    return ev.originator === this.$.appDescription ? this.scrollDescription(-1) : false;
  },

  viewerShowing: function () {
    return !!this.$.imageViewer && this.$.imageViewer.showing;
  },

  viewerButtons: function () {
    return [this.$.viewerPrevButton, this.$.viewerNextButton, this.$.imageViewer.$.closeButton]
      .filter(function (b) { return !!b; });
  },

  // Buttons in the viewer take focus (and turn pink) only under the pointer;
  // with the remote's arrow keys nothing in the viewer has focus.
  setViewerButtonsFocusable: function (focusable) {
    this.viewerButtons().forEach(function (b) { b.spotlight = focusable; });
    var current = Spotlight.getCurrent();
    if (!focusable && current && current.isDescendantOf && current.isDescendantOf(this.$.imageViewer)) {
      Spotlight.unspot();
    }
  },

  spotlightModeChanged: function (sender, ev) {
    if (this.viewerShowing()) this.setViewerButtonsFocusable(!!ev.pointerMode);
  },

  // The viewer gives no control focus by itself: with the remote, left and
  // right switch images and Back closes; the buttons only light up under the
  // Magic Remote pointer.
  openViewer: function () {
    var self = this;
    this.setViewerButtonsFocusable(Spotlight.getPointerMode());
    this.$.imageViewer.show();
    if (!Spotlight.getPointerMode()) Spotlight.unspot();
    if (!this.viewerKeyHandler) {
      this.viewerKeyHandler = function (ev) {
        if (!self.$.imageViewer.showing) return;
        var current = Spotlight.getCurrent();
        // a button under the pointer handles its own OK press
        if (Spotlight.getPointerMode() && current && current.isDescendantOf(self.$.imageViewer) && ev.keyCode === 13) return;
        if (ev.keyCode === 37 || ev.keyCode === 39) {
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.keyCode === 37) self.viewerPrev(); else self.viewerNext();
        } else if (ev.keyCode === 38 || ev.keyCode === 40 || ev.keyCode === 13) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      };
      window.addEventListener('keydown', this.viewerKeyHandler, true);
    }
  },

  destroy: function () {
    if (this.viewerKeyHandler) window.removeEventListener('keydown', this.viewerKeyHandler, true);
    this.inherited(arguments);
  },

  // repogen puts the screenshots above the description as
  // <div class="webosbrew-screenshots"> so clients can replace it; we show
  // them ourselves, so drop it then.
  withoutScreenshots: function (html) {
    if (typeof html !== 'string' || !this.validScreenshots().length) return html;
    var doc = document.implementation.createHTMLDocument('');
    doc.body.innerHTML = html;
    var strips = doc.body.querySelectorAll('.webosbrew-screenshots');
    for (var i = 0; i < strips.length; i++) strips[i].parentNode.removeChild(strips[i]);
    return doc.body.innerHTML;
  },

  // Images in the description are usually wrapped in a link to themselves,
  // which used to open the browser. Show them full screen instead; other
  // links keep opening the browser.
  descriptionClicked: function (ev) {
    var root = this.$.appDescription.hasNode();
    // While the viewer is open, nothing behind it reacts. (With the Magic
    // Remote's pointer hidden, OK "clicks" whatever has native focus, which
    // was the image's link.)
    if (this.viewerShowing()) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    // The image itself, or a link wrapping an image (a click from the OK key
    // lands on the link, not on the image).
    var el = ev.target, img = null;
    while (el && el !== root) {
      if (el.tagName === 'IMG' && !img) img = el;
      if (el.tagName === 'A') { if (!img) img = el.querySelector('img'); break; }
      el = el.parentNode;
    }
    if (!img || !this.isViewableImage(img)) return this.openDescriptionLink(null, ev);
    ev.preventDefault();
    ev.stopPropagation();
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    var images = Array.prototype.slice.call(root.querySelectorAll('img')).filter(this.isViewableImage);
    this.viewerSources = images.map(function (i) { return i.src; });
    this.viewerCaptions = null;
    this.showViewerImage(images.indexOf(img));
    this.viewerOrigin = null;
    this.openViewer();
  },

  // An image opens full screen unless it is a link to somewhere else (a
  // README badge pointing at CI, say): that link keeps opening the browser.
  isViewableImage: function (img) {
    var a = img.parentNode;
    while (a && a.tagName !== 'A' && a.tagName !== 'DIV') a = a.parentNode;
    if (!a || a.tagName !== 'A') return true;
    return a.href === img.src;
  },

  // Full-screen view of the screenshots and the description's images:
  // Moonstone Popup (scrim, close button, Back key) with a Moonstone Image, a
  // caption, and previous/next buttons when there is more than one image.
  // Created on first use, which keeps opening the page itself fast.
  createViewer: function () {
    if (this.$.imageViewer) return;
    this.createComponent({
      kind: ImageViewerPopup, name: 'imageViewer', classes: 'hbc-image-viewer',
      showCloseButton: true, allowBackKey: true, autoDismiss: true, spotlightModal: true,
      onHide: 'viewerClosed',
      components: [
        {kind: MoonImage, name: 'viewerImage', classes: 'hbc-viewer-image', sizing: 'contain'},
        // the screenshot's caption from the repository, when it has one
        {name: 'viewerCaption', classes: 'hbc-viewer-caption', showing: false},
        {classes: 'hbc-viewer-nav', components: [
          {kind: IconButton, name: 'viewerPrevButton', icon: 'arrowlargeleft', small: true, ontap: 'viewerPrev'},
          {name: 'viewerCounter', classes: 'hbc-viewer-counter'},
          {kind: IconButton, name: 'viewerNextButton', icon: 'arrowlargeright', small: true, ontap: 'viewerNext'},
        ]},
      ],
    });
  },

  showViewerImage: function (index) {
    var count = (this.viewerSources || []).length;
    if (!count) return;
    this.createViewer();
    this.viewerIndex = (index + count) % count;
    this.$.viewerImage.set('src', this.viewerSources[this.viewerIndex]);
    this.$.viewerCounter.set('content', (this.viewerIndex + 1) + ' / ' + count);
    var caption = (this.viewerCaptions && this.viewerCaptions[this.viewerIndex]) || '';
    this.$.viewerCaption.set('content', caption);
    this.$.viewerCaption.set('showing', !!caption);
    this.$.imageViewer.addRemoveClass('hbc-has-caption', !!caption);
    var several = count > 1;
    this.$.viewerPrevButton.set('showing', several);
    this.$.viewerNextButton.set('showing', several);
    this.$.viewerCounter.set('showing', several);
  },

  viewerPrev: function () {
    if ((this.viewerSources || []).length > 1) this.showViewerImage(this.viewerIndex - 1);
    return true;
  },

  viewerNext: function () {
    if ((this.viewerSources || []).length > 1) this.showViewerImage(this.viewerIndex + 1);
    return true;
  },

  transitionFinished: function (evt) {
    // We are launching a web request in post transition to fix a race condition
    // when showing the error popup, whoops.
    if (!evt.isOffscreen) {
      this.refresh();
      if (!this.settled) {
        this.settled = true;
        setTimeout(this.renderScreenshots.bind(this), 0);
      }
    }
  },

  version: function (v) {
    var pkgver = (this.packageInfo && this.packageInfo.isReady()) ? this.packageInfo.get('version') : 'unknown';
    var localver = (this.appInfo && this.appInfo.version) ? this.appInfo.version : undefined;
    return pkgver + ((localver && localver != pkgver) ? ' (installed: ' + localver + ')' : '');
  },

  installDisabled: function () {
    var disabled = this.appInfo === undefined || !this.packageInfo.isReady() || this.packageInfo.isError() || (this.appInfo !== null && this.appInfo.version === this.packageInfo.get('version'))
    console.info('installDisabled:', this.appInfo ? this.appInfo.version : undefined, this.packageInfo ? this.packageInfo.get('version') : undefined, disabled);
    return disabled;
  },

  refresh: function () {
    console.info('refresh');
    if (this.model.get('manifest')) {
      this.set('packageInfo', new Model(this.model.get('manifest')));
      this.packageInfo.set('status', States.READY);
    } else {
      this.set('packageInfo', new Model(undefined, {
        source: new AjaxSource(),
        url: resolveURL(this.model.get('manifestUrl'), this.repositoryURL),
      }));
      this.packageInfo.fetch({
        // Why is model.status non-observable by default!?
        success: function (t) {t.set('status', t.status);},
        error: function (t) {t.set('status', t.status);},
      });
    }

    if (this.model.get('fullDescriptionUrl')) {
      this.set('descriptionModel', new Model(undefined, {
        source: new AjaxSource(),
        options: {parse: true},
        url: resolveURL(this.model.get('fullDescriptionUrl'), this.repositoryURL),
        parse: function (data) {
          return {content: data || '<p>No description provided for this package</p>'};
        },
      }));
      this.descriptionModel.fetch({
        handleAs: 'text',
        success: function (t) {t.set('status', t.status);},
        error: function(t) {t.set('status', t.status);},
      });
    } else {
      this.set('descriptionModel', new Model({content: this.model.get('shortDescription') || '<p>No description provided for this package</p>'}));
      this.descriptionModel.set('status', States.READY);
    }

    this.$.appInfoCall.send({id: this.model.get("id")});
    console.info('appinfo sent:', this.appInfoRequest);
  },
  rendered: kind.inherit(function (sup) {
    return function () {
      sup.apply(this, arguments);
      var self = this;
      // Handle native link activation before Spotlight processes the click.
      this.$.appDescription.hasNode().onclick = function (event) {
        return self.descriptionClicked(event);
      };
      // Images in the description load after it is rendered and make it
      // taller. The Scroller keeps the scroll limit it measured before, so
      // the remote's arrows would not scroll until the wheel was used; measure
      // again once an image has loaded (load does not bubble, hence capture).
      var node = this.$.appDescription.hasNode();
      if (this.remeasuredNode === node) return;
      this.remeasuredNode = node;
      var scroller = this.$.descriptionScroller;
      var remeasure = function () { if (!scroller.destroyed) scroller.resize(); };
      node.addEventListener('load', remeasure, true);
      node.addEventListener('error', remeasure, true);
    };
  }),
  openExternalURL: function (url) {
    if (typeof url !== 'string' || !url.trim()) return;
    var link = document.createElement('a');
    link.href = url;
    if (link.protocol === 'http:' || link.protocol === 'https:') {
      this.$.launchCall.send({id: 'com.webos.app.browser', params: {target: link.href}});
    }
  },
  openDescriptionLink: function (sender, event) {
    var root = this.$.appDescription.hasNode();
    var node = event.target;
    if (!root || !node || !root.contains(node)) return;
    while (node && node !== root) {
      if (node.nodeName.toLowerCase() === 'a') {
        event.preventDefault();
        this.openExternalURL(node.getAttribute('href'));
        return true;
      }
      node = node.parentNode;
    }
  },
  openProjectPage: function () {
    this.openExternalURL(this.packageInfo.get('sourceUrl'));
  },
  installApp: function () {
    console.info('installApp...');
    this.installRequest = this.$.installCall.send({
      ipkUrl: resolveURL(this.packageInfo.get('ipkUrl'), this.model.get('manifestUrl') || this.repositoryURL),
      ipkHash: this.packageInfo.get('ipkHash').sha256,
      id: this.model.get("id"),
      subscribe: true,
    });
    this.$.installButton.set('disabled', true);
  },
  launchApp: function () {
    this.$.launchCall.send({id: this.model.get("id")});
  },
  uninstallApp: function () {
    this.$.uninstallCall.send({id: this.model.get("id")});
    // until the answer refreshes appInfo (which sets it again)
    this.$.uninstallButton.set('disabled', true);
  },

  onInstallResponse: function (sender, msg) {
    console.info('installResponse:', msg, msg.finished, msg.statusText);
    if (msg.progress !== undefined && msg.progress < 99) {
      this.$.installButton.animateProgressTo(msg.progress);
    } else if (msg.finished) {
      console.info('Finishing!');
      this.$.installButton.set('progress', 100);
      this.$.installButton.set('disabled', false);
      this.$.installCall.cancel(this.installRequest);
      this.appInfoRequest = this.$.appInfoCall.send({id: this.model.get("id")});
    }
  },

  showError: function(msg, operation) {
    console.info('install error:', msg);
    var errorText = String(msg.errorText || '');
    var errorMessage = 'An error occurred during ' + Dom.escape(operation) + ': ' + Dom.escape(errorText);
    if (errorText.indexOf('luna-send-pub') != -1 && errorText.indexOf('ECONNREFUSED') != -1) {
      errorMessage += '<br /><br />If you just updated Homebrew Channel app you may need to perform a reboot.';
    }
    this.$.errorPopup.setContent(errorMessage);
    this.$.errorPopup.show();
  },

  onInstallError: function (sender, msg) {
    this.showError(msg, 'installation');
    this.$.installButton.set('progress', 0);
    this.$.installButton.set('disabled', false);
    this.$.installCall.cancel(this.installRequest);
  },

  onUninstallResponse: function(sender, msg) {
    this.$.appInfoCall.send({id: this.model.get("id")});
  },

  onUninstallError: function (sender, msg) {
    this.showError(msg, 'removal');
    this.$.appInfoCall.send({id: this.model.get("id")});
  },

  onAppInfoResponse: function (sender, msg) {
    console.info('appInfo:', msg, sender);
    if (msg.appInfo) {
      this.set('appInfo', msg.appInfo);
    } else {
      this.set('appInfo', null);
    }
  },
  onAppInfoError: function (sender, msg) {
    console.warn('appInfo read failed:', msg, sender);
    this.set('appInfo', null);
  },

  onLaunchResponse: function (sender, msg) {
    console.info('launch response:', msg);
  },

  onLaunchError: function (sender, msg) {
    console.warn('launch error:', msg);
  },

  onKeyUp: function (sender, evt) {
    // Remote button "5": reinstall (only meaningful for an installed app)
    if (evt.keyCode == 53 && this.appInfo) {
      this.$.installButton.set('disabled', false);
      this.$.installButton.set('content', 'Reinstall');
    }
  }
});

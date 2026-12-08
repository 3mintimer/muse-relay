import type { AppController, Attachment, ChatDestination, Settings, Snapshot, Space, SpaceItem, Message } from '../core/types';
import { unreadMessageIds } from '../core/chat';
import { avatarDisplay } from '../core/motions';
import { headAngleDial } from './head-angle';
import { connectionSignature, defaults, endpoint, resolveSonioxConnection, sonioxAuthMode } from '../core/config';
import { button, el, externalLink, icon, type IconName } from './dom';
import { animationPrompt, avatarPrompt, museSetupPrompt, spacePrompt, widgetAlertPrompt, type SpaceFormat, type SpacePromptControl, type SpacePromptOptions } from './prompts';
import { locales, resolveLocale, translate } from '../core/i18n';
import { motionKinds, type MotionKind, type Language } from '../core/types';
import { checkSonioxConnection } from '../core/soniox';
import { spaceSamples, sampleControls, samplePreview, type SpaceSample } from '../../guide/web/space-samples.js';
import '../../guide/web/space-samples.css';
import { sliderValue } from '../../protocol/space-controls.mjs';
import { directWidget } from '../core/widget';
import { releaseUpdate, releaseUpdateRequest } from './release-update';

type View = 'chat' | 'spaces' | 'settings' | 'shortcuts';
type FeedbackLocation = 'page' | 'connection' | 'save' | 'prompts' | 'voice' | 'avatar' | 'destination' | 'widget' | 'widget-alerts';
type SpaceAddPage = 'choose' | 'samples' | 'create' | 'prompt' | 'receive' | 'register';
type SpaceExample = SpaceSample['id'];

const guideUrl = 'https://muse-relay-guide.spicy-cup-4319.chatgpt.site/';
const updateReadKey = 'muse-relay-read-update';
type GuideSection = 'setup' | 'connection' | 'voice' | 'relay' | 'feedback';
function guideLink(label: string, section: GuideSection) {
  return externalLink(label, guideUrl + '#' + section);
}

export function mountApp(root: HTMLElement, controller: AppController): () => void {
  let savedSettings = controller.state.settings;
  let draft = { ...savedSettings };
  const settingKeys = Object.keys(draft) as (keyof Settings)[];
  let submittedDraft: Settings | undefined;
  let wizard = !draft.configured;
  let step = 0;
  let view: View = 'chat';
  let updatesOpen = false;
  let updatesRead = false;
  let previousScroll = 0;
  let updateCopy: 'copied' | 'select' | undefined;
  try { updatesRead = localStorage.getItem(updateReadKey) === releaseUpdate.to; } catch { /* Storage is optional. */ }
  let composer = '';
  let attachment: Attachment | undefined;
  let activeSpace = '';
  let editingSpaces = false;
  let spaceAddPage: SpaceAddPage | null = null;
  let spaceExample: SpaceExample = 'dashboard';
  let browsingExample: SpaceExample = 'dashboard';
  let spaceCreation: SpacePromptOptions | null = null;
  let spaceToRemove: {id: string; title: string} | null = null;
  const spaceDrafts=new Map<string,{signature:string;value:number|string}>();
  let spaceConfirm:{spaceId:string;itemId:string;title:string;message:string}|undefined;
  let uiError = '';
  let uiNotice = '';
  let working = false;
  let feedbackLocation: FeedbackLocation = 'page';
  let testResult: Snapshot | null = null;
  let testedSignature = '';
  let destinationDraft: { connection: string; mode: ChatDestination['mode']; session: string } | undefined;
  let widgetReadKey = '';
  let revealWidgetNotificationKey = false;
  let revealWidgetAlertPrompt = false;
  let tutorial = false;
  let tutorialMode: 'chat' | 'spaces' = 'chat';
  let tutorialStep = 0;
  let tutorialDemo = false;
  let promptOpen = false;
  let help: { title: string; content: () => Node; focus: string } | null = null;
  const settingsGroups = new Set<string>();
  let voiceTest: { signature: string; ok: boolean; message: string } | null = null;
  let avatarRequestOpen:'avatar'|'motion'|undefined;
  let calibrationStatus = '';
  let measuringZero = false;
  let importOpen = false;
  let gistInitializerOpen = false;
  let originHelpOpen = false;
  let gatewayHelpOpen = false;
  let sonioxGatewayHelpOpen = false;
  let sonioxDetailsOpen = false;
  let importText = '';
  let confirmForget = false;
  let historyOpen = false;
  let historyMode: 'older' | 'read' = 'older';
  let renderPending = false;
  let viewportFrame = 0;
  let pressedPointer: number | null = null;
  let deferredRender = false;
  let renderedPage = '';
  const scrollArea = el('div', 'app-scroll');
  const shell = el('div', 'app-shell', scrollArea);
  root.replaceChildren(shell);
  const t = (ja: string, en: string, values: Record<string, string | number> = {}) => translate(draft.language, ja, en, values);
  const languageOptions = (): [Language, string][] => [['system', t('端末に合わせる', 'Follow phone')], ...locales.map(locale => [locale.code, locale.label] as [Language, string])];
  const signature = (settings = draft) => connectionSignature(settings);
  const voiceSignature = (settings = draft) => JSON.stringify([sonioxAuthMode(settings), settings.sonioxApiKey, settings.sonioxTokenUrl, settings.sonioxTokenAuth, settings.sonioxGatewayToken, signature(settings), settings.language]);
  const connectionChecked = () => Boolean(testResult && testedSignature === signature());
  const relayLiveVoice = () => draft.relay !== 'gist' && (connectionChecked() ? testResult
    : signature() === signature(controller.state.settings) ? controller.state.snapshot : null)?.capabilities?.live_transcription === true;
  const needsConnectionCheck = () => signature() !== signature(controller.state.settings) && !connectionChecked();
  const settingsDirty = () => settingKeys.some(key => key !== 'savedPrompts' && draft[key] !== savedSettings[key]);
  const promptsDirty = () => draft.savedPrompts.some((value, slot) => value !== savedSettings.savedPrompts[slot]);
  const editable = () => !working && !controller.state.busy;

  function changed<K extends keyof Settings>(key: K, value: Settings[K]) {
    if (key === 'customRelayUrl' && draft.customRelayUrl.trim() && draft.customRelayUrl.trim().replace(/\/$/, '') !== String(value).trim().replace(/\/$/, '')) {
      draft.customRelayToken = ''; draft.customGatewayToken = '';
    }
    if (key === 'widgetUrl' && draft.widgetUrl.trim() !== String(value).trim()) draft.widgetToken = '';
    draft[key] = value;
    if (key === 'sonioxApiKey' && String(value).trim() && draft.sonioxAuth === 'auto') draft.sonioxAuth = 'api-key';
    uiError = ''; uiNotice = '';
  }
  async function saveDraft(configured: boolean, values = { ...draft, savedPrompts: savedSettings.savedPrompts }) {
    submittedDraft = values;
    try { await controller.saveSettings({ ...submittedDraft, configured }); }
    finally { submittedDraft = undefined; }
  }
  function theme() {
    document.documentElement.dataset.evenTheme = draft.theme;
    document.documentElement.lang = resolveLocale(draft.language);
  }
  function scheduleRender() {
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => { renderPending = false; render(); });
  }
  async function run(action: () => Promise<void>, location: FeedbackLocation = 'page') {
    if (working) return;
    working = true; feedbackLocation = location; uiError = ''; uiNotice = ''; render();
    try { await action(); } catch (error) {
      // Controller errors remain live so a successful glasses-side retry clears the phone too.
      if (!controller.state.error) uiError = error instanceof Error ? error.message : t('操作に失敗しました。', 'The action failed.');
    }
    finally { working = false; render(); }
  }
  function focusKey(node: HTMLElement, key: string) { node.dataset.focus = key; return node; }
  function small(text: string) { return el('p', 'even-help', text); }
  function hint(title: string, content: string | (() => Node), key = title, compact = false) {
    const trigger = button(compact ? t('ヒント', 'Hint') : title, () => {
      help = { title, content: typeof content === 'string' ? () => el('p', 'message-body', content) : content, focus: `hint-${key}` }; render();
    }, { secondary: true, icon: 'help', className: compact ? 'hint-button' : 'hint-link small-button' });
    trigger.setAttribute('aria-label', `${title}: ${t('ヒント', 'Hint')}`); trigger.setAttribute('aria-haspopup', 'dialog');
    focusKey(trigger, `hint-${key}`); return trigger;
  }
  function withHint(node: HTMLElement, title: string, content: string | (() => Node)) {
    return el('div', 'with-hint', node, hint(title, content, title, true));
  }
  function helpDialog() {
    const current = help!;
    const close = () => { help = null; render(); root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(current.focus)}"]`)?.focus({ preventScroll: true }); };
    const dialog = el('dialog', 'tutorial-dialog hint-dialog'); dialog.setAttribute('aria-labelledby', 'hint-title');
    const title = el('h2', 'page-title', current.title); title.id = 'hint-title';
    dialog.append(el('div', 'page-toolbar', title, focusKey(button(t('閉じる', 'Close'), close, { secondary: true, icon: 'close', className: 'small-button' }), 'hint-close')), current.content());
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('click', event => { if (event.target === dialog) { const r = dialog.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close(); } });
    return dialog;
  }
  function settingsGroup(key: string, title: string, value: string, ...nodes: (Node | null)[]) {
    const group = el('details', 'settings-group'); group.dataset.group = key;
    group.open = settingsGroups.has(key);
    group.append(el('summary', '', el('span', '', title), el('span', 'muted', value)), el('div', 'settings-group-body', ...nodes));
    // A relay refresh or first keystroke may rebuild this group before the native
    // asynchronous toggle event. Record the user's selection during activation.
    group.addEventListener('click', event => {
      if (!(event.target instanceof Element) || event.target.closest('summary') !== group.firstElementChild) return;
      event.preventDefault();
      group.open = !group.open;
      if (group.open) settingsGroups.add(key); else settingsGroups.delete(key);
    });
    return group;
  }
  function openVoiceSettings() { view = 'settings'; settingsGroups.add('voice'); render(); root.querySelector('[data-group="voice"]')?.scrollIntoView({ block: 'start' }); }
  function capabilityHelp() {
    const body = el('div', 'capability-help');
    const dependent = t('中継による', 'Relay dependent');
    const row = (label: string, gist: string, gadget: string, custom = dependent) =>
      el('tr', '', el('th', '', label), ...[gist, gadget, custom].map(value => el('td', '', value)));
    body.append(el('table', 'capability-table', el('thead', '', row('', 'Gist', 'Gadget', relayName('custom'))), el('tbody', '',
      row(t('チャット・スペース', 'Chat & Spaces'), '✓', '✓'), row(t('画像を受信', 'Receive images'), '✓', '✓'), row('Soniox', '✓', '✓', '✓'),
      row(t('中継に使う機器', 'Relay device'), '—', 'ESP32 / Linux'),
      row(t('機器の接続状態', 'Device status'), '—', '✓', '—'),
      row(voiceTitle('muse'), t('Muse側で対応', 'Muse handler'), 'SDK → Muse'),
      row(t('画像を送信', 'Send images'), t('Muse側で対応', 'Muse handler'), t('中継による', 'Relay dependent')))));
    body.append(el('p', 'message-body', t('Gist は Muse 側の監視・処理を使います。Gadget は HTTPS 中継と、対応 ESP32 または Linux アダプターを使います。', 'Gist uses a watcher and handler on the Muse side. Gadget uses an HTTPS relay with a supported ESP32 or a Linux adapter.')),
      el('p', 'message-body', relayName('custom') + ' · ' + t('Museとの接続方法は自分で設定', 'Choose how your server connects to Muse')));
    return body;
  }
  function field(key: keyof Settings, label: string, placeholder = '', secret = false) {
    const labelEl = el('label', 'field'); const id = `setting-${key}`;
    labelEl.htmlFor = id; labelEl.append(el('span', 'field-label', label));
    const input = el('input', 'even-input'); input.id = id; input.type = secret ? 'password' : 'text';
    input.setAttribute('aria-label', label); input.autocomplete = 'off'; input.spellcheck = false; input.value = String(draft[key]); input.placeholder = placeholder;
    input.setAttribute('autocapitalize', 'none'); focusKey(input, id);
    input.addEventListener('input', () => { changed(key, input.value as never); scheduleRender(); });
    const wrap = el('div', secret ? 'secret-field' : '', input);
    if (secret) {
      const show = button(t('表示', 'Show'), () => {
        input.type = input.type === 'password' ? 'text' : 'password';
        show.textContent = input.type === 'password' ? t('表示', 'Show') : t('隠す', 'Hide');
        show.setAttribute('aria-pressed', String(input.type === 'text'));
      }, { secondary: true, className: 'secret-toggle' });
      show.setAttribute('aria-label', `${label}: ${t('表示を切り替え', 'toggle visibility')}`); show.setAttribute('aria-pressed', 'false'); wrap.append(show);
    }
    labelEl.append(wrap); return labelEl;
  }
  function onSelect(input: HTMLSelectElement, change: (value: string) => void) {
    input.onchange = event => change((event.currentTarget as HTMLSelectElement).value);
  }
  function select<K extends keyof Settings>(key: K, label: string, options: [Settings[K], string][], after?: () => void, selectedValue = draft[key]) {
    const row = el('label', 'even-row select-row', el('span', 'even-row-label', label));
    const input = el('select', 'compact-select'); focusKey(input, `select-${key}`); input.setAttribute('aria-label', label);
    for (const [value, name] of options) { const option = el('option', '', name); option.value = String(value); option.selected = selectedValue === value; input.append(option); }
    onSelect(input, selected => {
      const value = typeof draft[key] === 'number' ? Number(selected) : selected;
      changed(key, value as Settings[K]); after?.(); render();
    });
    row.append(input); return row;
  }
  function toggle(label: string, checked: boolean, action: (checked: boolean) => void, hint?: string) {
    const row = el('label', 'even-row', el('span', 'even-row-label', label, hint ? el('span', 'row-hint', hint) : null));
    const input = el('input', 'even-switch'); input.type = 'checkbox'; input.checked = checked; input.setAttribute('role', 'switch');
    input.addEventListener('change', () => action(input.checked)); row.append(input); return row;
  }
  function header() {
    const updates = focusKey(button(updatesOpen ? t('戻る', 'Back') : updatesRead ? t('お知らせ', 'Updates') : t('新着のお知らせ', 'New update'), () => {
      updatesOpen = !updatesOpen;
      if (updatesOpen) {
        previousScroll = scrollArea.scrollTop;
        updateCopy = undefined;
        updatesRead = true;
        try { localStorage.setItem(updateReadKey, releaseUpdate.to); } catch { /* Storage is optional. */ }
      }
      render();
      if (!updatesOpen) scrollArea.scrollTop = previousScroll;
      root.querySelector<HTMLElement>(updatesOpen ? '#updates-title' : '[data-focus="updates-toggle"]')?.focus({ preventScroll: true });
    }, { secondary: true, highlighted: !updatesRead, className: 'small-button' }), 'updates-toggle');
    return el('header', 'app-header', el('h1', '', 'Muse Relay'), !updatesOpen && !wizard && (view === 'shortcuts' ? promptsDirty() : settingsDirty()) ? el('span', 'muted', t('未保存の変更', 'Unsaved changes')) : null, updates);
  }
  function updatesContent() {
    const { from, to } = releaseUpdate;
    const request = releaseUpdateRequest(resolveLocale(draft.language) === 'ja');
    const title = el('h2', 'page-title', t('お知らせ', 'Updates')); title.id = 'updates-title'; title.tabIndex = -1;
    const configured = !wizard && controller.state.settings.configured;
    const draftOccupied = Boolean(composer || attachment);
    const preview = el('p', 'message-body update-request', request); preview.id = 'update-request';
    const copyStatus = small(updateCopy === 'copied' ? t('コピーしました。Muse とのチャットに貼り付けてください。', 'Copied. Paste it into your Muse chat.')
      : updateCopy === 'select' ? t('依頼文を選択してコピーしてください。', 'Select the request text to copy it.') : '');
    copyStatus.setAttribute('role', 'status');
    const copy = focusKey(button(t('依頼文をコピー', 'Copy request'), () => {
      void (async () => {
        try { await navigator.clipboard.writeText(request); updateCopy = 'copied'; }
        catch { updateCopy = 'select'; }
        render();
        if (updateCopy === 'select' && updatesOpen) {
          const text = root.querySelector('#update-request');
          if (text) document.getSelection()?.selectAllChildren(text);
        }
      })();
    }, { secondary: true, icon: 'copy' }), 'copy-update-request');
    const add = button(t('チャットの下書きへ', 'Add to chat draft'), () => {
      if (!addToChatDraft(request)) return;
      updatesOpen = false;
      render();
      root.querySelector<HTMLElement>('[data-focus="composer"]')?.scrollIntoView({ block: 'nearest' });
    }, { icon: 'chat', disabled: !configured || draftOccupied || !editable() || controller.state.recording });
    return el('main', 'page updates-content', title,
      el('h3', 'update-version', t('Muse Relay {from} から {to} へ', 'Muse Relay {from} to {to}', { from, to })),
      el('ul', 'update-changes',
        el('li', '', t('通信が途切れた後の返信取得、G2の録音設定、スペース表示が改善されました。', 'The app improves chat recovery, G2 recording settings, and Space display.')),
        el('li', '', t('チャット先の切り替え、Gadgetのチャット付随情報の分離、ダッシュボードのウィジェットには、使う機能と接続方式に応じた準備が必要です。', 'Chat destination switching, separate Gadget chat context, and Dashboard widgets may need setup for your connection.')),
        el('li', '', t('「設定 → G2への更新通知」から、Museに通知する条件と文面を頼めます。通知を受けたらMuse Relayを開くと同期します。', 'In Settings → G2 update alerts, ask Muse what to notify you about and what the alert should say. Open Muse Relay after an alert to sync.'))),
      el('section', 'even-card form-card', el('h3', 'update-version', t('Museへの更新依頼', 'Update request for Muse')),
        el('p', 'message-body', t('今のMuseとのチャットに依頼文を送り、使っている構成の確認と必要な更新を頼めます。', 'Send this request in your Muse chat to check your setup and apply the updates it needs.')),
        el('div', 'update-actions', add, copy),
        !configured ? small(t('接続設定の前は、依頼文をコピーして普段のMuseとのチャットに貼り付けられます。', 'Before setup, copy the request to your usual Muse chat.'))
          : draftOccupied ? small(t('書きかけの下書きがあります。下書きを空にするか、依頼文をコピーしてください。', 'You have an unsent draft. Clear it first or copy this request.')) : null,
        copyStatus, preview));
  }
  function relayName(mode: Settings['relay']) {
    if (mode === 'gist') return 'GitHub Gist';
    return mode === 'gadget' ? 'Muse Gadget SDK' : t('カスタム中継サーバー', 'Custom relay server');
  }
  function relayIcon(mode: Settings['relay']): IconName {
    return mode === 'gist' ? 'cloud' : 'network';
  }
  function audioRelay(settings = draft) {
    return settings.relay === 'gist' ? 'GitHub Gist' : t('HTTPS 中継', 'HTTPS relay');
  }
  function voiceTitle(mode: Settings['voice']) {
    return mode === 'soniox' ? t('Soniox（アプリから直接）', 'Soniox (direct from app)') : t('中継先で文字起こし', 'Transcribe via relay');
  }
  function flow(settings = draft) {
    const nodes: [string, IconName, string?][] = [
      ['G2', 'glasses'], [t('スマホ', 'Phone'), 'phone'],
      ...(settings.relay === 'custom' ? [[relayName('custom'), 'network'] as [string, IconName]] : settings.relay === 'gist' ? [[t('GitHub Gist', 'GitHub Gist'), 'cloud'] as [string, IconName]] : [
        [t('HTTPS 中継', 'HTTPS relay'), 'network'] as [string, IconName], ['Muse Gadget', 'network', 'ESP32 / Linux'] as [string, IconName, string],
      ]), ['Muse', 'chat'],
    ];
    const track = el('ol', 'flow-track');
    nodes.forEach(([label, name, detail], index) => {
      const li = el('li', 'flow-node', icon(name), el('span', '', label), detail ? el('small', '', detail) : null);
      if (index) {
        const arrow = el('span', 'flow-arrow', '›'); arrow.setAttribute('aria-hidden', 'true'); li.prepend(arrow);
      }
      track.append(li);
    });
    const block = el('figure', 'flow-panel', el('figcaption', 'section-title', t('データの流れ', 'Data flow')), track);
    const voiceRoute = settings.voice === 'soniox'
      ? t('音声 → Soniox → 確定文字を{relay}へ', 'Audio → Soniox → final text to {relay}', { relay: audioRelay(settings) })
      : settings.relay === 'gist' ? t('音声ファイル → Gist → Muse側の処理', 'Audio file → Gist → Muse handler')
        : settings.relay === 'custom' ? t('音声 → カスタム中継 → Muse', 'Audio → custom relay → Muse')
        : t('音声ファイル → HTTPS中継 → Gadget → Muse', 'Audio file → HTTPS relay → Gadget → Muse');
    block.append(el('div', 'voice-flow', icon('mic'), el('span', '', voiceRoute)));
    return block;
  }
  function status() {
    const s = controller.state;
    const group = el('div', 'connection-strip'); group.setAttribute('aria-label', t('接続状態', 'Connection status'));
    group.append(el('span', `status-pill ${s.glasses ? 'is-ready' : ''}`, icon('glasses'), t(s.glasses ? 'G2 接続済み' : 'G2 未接続', s.glasses ? 'G2 connected' : 'G2 not connected')));
    const relay = s.settings.relay === 'gist' ? 'Gist' : s.settings.relay === 'gadget' ? 'Muse Gadget' : relayName('custom');
    group.append(el('span', `status-pill ${s.connected ? 'is-ready' : ''}`, icon(s.settings.relay === 'gist' ? 'cloud' : 'network'), s.connected ? t('{relay} 接続済み', '{relay} connected', { relay }) : t('{relay} 未接続', '{relay} not connected', { relay })));
    if (s.settings.relay === 'gadget') group.append(el('span', 'status-pill', icon('network'), s.snapshot.device?.connected ? t('機器 オンライン', 'Device online') : t('機器 応答待ち', 'Waiting for device')));
    if (s.displaySleeping) {
      const label = el('span', 'display-sleeping-label', icon('pause'), t('G2 表示は非表示中', 'G2 display hidden')); label.setAttribute('role', 'status');
      group.append(el('div', 'display-sleeping', label,
        button(t('表示を戻す', 'Restore display'), () => { void run(() => controller.restoreDisplay()); }, { secondary: true, icon: 'glasses', className: 'small-button', disabled: !editable() || !s.glasses || s.recording })));
    }
    return group;
  }
  function notifications(location: FeedbackLocation = 'page') {
    const box = el('div', 'notifications');
    if (feedbackLocation !== location) return box;
    const error = uiError || controller.state.error;
    if (error) { const p = el('p', 'feedback error', error); p.setAttribute('role', 'alert'); box.append(p); }
    const savedNotice = controller.state.notice;
    const browserNotice = ['グラスと音声は Even アプリから利用できます。', 'Open in the Even app for glasses and voice.'].includes(savedNotice);
    const notice = location === 'prompts' || location === 'widget' ? uiNotice : location === 'save' ? (!settingsDirty() ? uiNotice : '')
      : uiNotice || (browserNotice ? t('グラスと音声は Even アプリから利用できます。', 'Glasses and voice are available in the Even app.') : savedNotice);
    if (notice && !error) { const p = el('p', 'feedback', notice); p.setAttribute('role', 'status'); box.append(p); }
    return box;
  }
  function relayChoice() {
    const choices = el('fieldset', 'relay-choices'); choices.append(el('legend', 'sr-only', t('中継方式', 'Relay method')));
    for (const mode of ['gist', 'gadget', 'custom'] as const) {
      const selected = draft.relay === mode;
      const input = el('input', 'even-radio'); input.type = 'radio'; input.name = 'relay'; input.value = mode; input.checked = selected;
      focusKey(input, `relay-${mode}`);
      input.addEventListener('change', () => { changed('relay', mode); testResult = null; render(); });
      const description = mode === 'gist' ? t('専用の中継機器なし', 'No dedicated relay device')
        : mode === 'gadget' ? t('対応 ESP32 または Linux（要アダプター）', 'Compatible ESP32 or Linux with an adapter')
        : t('Museとの接続方法は自分で設定', 'Choose how your server connects to Muse');
      const label = el('label', `relay-choice ${selected ? 'is-selected' : ''}`, icon(relayIcon(mode)),
        el('span', 'choice-copy', el('strong', '', relayName(mode)), el('span', '', description)), input);
      choices.append(label);
    }
    return el('div', '', choices, flow(), withHint(el('div', 'feature-strip', icon('chat'), icon('spaces'), icon('image'), el('span', '', t('チャット・スペース・画像受信', 'Chat · Spaces · receive images'))), t('中継方式の違い', 'Compare relay methods'), capabilityHelp));
  }
  function importConnection() {
    const area = el('div', 'import-box');
    area.append(button(t('接続設定を読み込む', 'Import connection settings'), () => { importOpen = !importOpen; render(); }, { secondary: true, icon: 'copy', className: 'full-width' }));
    if (importOpen) {
      const label = el('label', 'field', el('span', 'field-label', t('セットアップ画面でコピーした設定', 'Settings copied from the setup page')));
      const text = el('textarea', 'even-input import-text'); text.value = importText; text.rows = 3; text.spellcheck = false; focusKey(text, 'import-config');
      text.addEventListener('input', () => { importText = text.value; }); label.append(text); area.append(label);
      area.append(button(t('読み込む', 'Import'), () => {
        try {
          const parsed: unknown = JSON.parse(importText);
          if (!parsed || typeof parsed !== 'object') throw new Error('Invalid configuration');
          const data = parsed as Record<string, unknown>;
          if (data.relay !== 'gadget' || typeof data.relayUrl !== 'string' || typeof data.relayToken !== 'string') throw new Error('Invalid configuration');
          for (const key of ['relayUrl', 'relayToken', 'gatewayToken', 'sonioxTokenUrl', 'sonioxTokenAuth', 'sonioxGatewayToken'] as const) changed(key, typeof data[key] === 'string' ? data[key] : '');
          changed('relay', 'gadget'); changed('sonioxAuth', 'token-server');
          // Standard server exports become automatic settings; custom endpoints keep their own credentials.
          try {
            if (endpoint(draft.sonioxTokenUrl) === `${endpoint(draft.relayUrl)}/v1/soniox-token`
              && draft.sonioxTokenAuth.trim() === draft.relayToken.trim() && draft.sonioxGatewayToken.trim() === draft.gatewayToken.trim()) {
              for (const key of ['sonioxTokenUrl', 'sonioxTokenAuth', 'sonioxGatewayToken'] as const) changed(key, '');
            }
          } catch { /* Empty or custom connection details are checked when saved. */ }
          importText = ''; importOpen = false; uiNotice = t('読み込みました。接続を確認してください。', 'Imported. Check the connection next.'); render();
        } catch { uiError = t('接続設定の形式を確認してください。', 'Check the connection settings format.'); render(); }
      }));
    }
    return area;
  }
  function copyValue(label: string, value: string, key: string, location: FeedbackLocation = 'page') {
    const input = el('input', 'even-input copy-value'); input.readOnly = true; input.value = value;
    input.setAttribute('aria-label', label); focusKey(input, key);
    const copy = button(t('コピー', 'Copy'), () => { void run(async () => {
      try { await navigator.clipboard.writeText(value); uiNotice = t('コピーしました。', 'Copied.'); }
      catch { const current = root.querySelector<HTMLInputElement>(`[data-focus="${key}"]`); current?.focus(); current?.select(); uiNotice = t('選択した内容をコピーしてください。', 'Copy the selected text.'); }
    }, location); }, { secondary: true, icon: 'copy', className: 'small-button' });
    copy.setAttribute('aria-label', t('{label}をコピー', 'Copy {label}', { label }));
    return el('div', 'copy-field', el('span', 'field-label', label), el('div', 'copy-value-row', input, copy));
  }
  function credentials() {
    const card = el('div', 'even-card form-card');
    card.append(el('h3', 'connection-heading', icon(relayIcon(draft.relay)), relayName(draft.relay)));
    if (draft.relay === 'gist') {
      card.append(field('gistId', t('Gist ID または URL', 'Gist ID or URL'), 'https://gist.github.com/…'), field('githubToken', t('GitHub トークン', 'GitHub token'), 'gist scope', true));
      card.append(hint(t('Gistの保存内容', 'Gist storage'), t('Secret Gist も、URL を知る人は閲覧できます。音声や画像は履歴に残ります。', 'Anyone with a secret Gist URL can read it. Audio and images remain in revision history.')));
      card.append(el('div', 'link-row', externalLink(t('Gist を作成', 'Create a Gist'), 'https://gist.github.com/'), externalLink(t('トークンを取得', 'Get a token'), 'https://github.com/settings/tokens/new?scopes=gist&description=Muse%20Relay')));
      const setup = el('details', 'gist-initializer', el('summary', '', t('初めて Gist を作る', 'Create your first Gist')), copyValue(t('ファイル名', 'Filename'), 'g2muse-relay.json', 'gist-filename'), copyValue(t('初期内容', 'Initial content'), '{"messages":[]}', 'gist-content'));
      setup.open = gistInitializerOpen; setup.addEventListener('toggle', () => { gistInitializerOpen = setup.open; }); card.append(setup);
    } else if (draft.relay === 'custom') {
      const doc = resolveLocale(draft.language) === 'ja' ? 'protocol.ja.md' : 'protocol.md';
      card.append(field('customRelayUrl', t('ベースURL', 'Base URL'), 'https://example.com/muse'),
        field('customRelayToken', t('スマートフォン用トークン（任意）', 'Phone access token (optional)'), '', true),
        hostingKey('customGatewayToken'), originSettings(),
        externalLink(t('実装仕様を見る', 'View protocol'), `https://github.com/3mintimer/muse-relay/blob/beta/docs/${doc}#custom-relay`));
    } else {
      card.append(importConnection(), field('relayUrl', t('中継サーバー URL', 'Relay server URL'), 'https://relay.example.com'), field('relayToken', t('スマートフォン用トークン', 'Phone access token'), '', true));
      card.append(hint(t('中継サーバー URL', 'Relay server URL'), t('外出先から接続できる HTTPS URL を入力します。', 'Use an HTTPS URL reachable when you are away from home.')));
      card.append(hostingKey('gatewayToken'), originSettings());
    }
    return card;
  }
  function hostingKey(key: 'gatewayToken' | 'customGatewayToken' | 'sonioxGatewayToken') {
    const isSoniox = key === 'sonioxGatewayToken';
    const details = el('details', 'gist-initializer', el('summary', '', t('ホスティング用接続キー（任意）', 'Hosting access key (optional)')),
      field(key, isSoniox ? t('一時キー発行先の接続キー', 'Access key for the token endpoint') : t('中継ホスティングの接続キー', 'Access key for relay hosting'), '', true));
    details.open = isSoniox ? sonioxGatewayHelpOpen : gatewayHelpOpen;
    details.addEventListener('toggle', () => { if (isSoniox) sonioxGatewayHelpOpen = details.open; else gatewayHelpOpen = details.open; });
    return details;
  }
  function originSettings() {
    const details = el('details', 'gist-initializer', el('summary', '', t('サーバー側の接続設定', 'Connection settings for your server')),
      copyValue(t('このアプリの接続元（Origin）', 'This app’s origin'), window.origin, 'app-origin'),
      hint(t('このアプリの接続元（Origin）', 'This app’s origin'), t('サーバー設定画面の「アプリの許可 Origin」へコピーします。Even アプリ内で表示した値を使ってください。', 'Copy this into “Allowed app origins” on your server setup page. Use the value shown inside the Even app.')));
    details.open = originHelpOpen; details.addEventListener('toggle', () => { originHelpOpen = details.open; });
    return details;
  }
  function recordingTargets(): [Settings['speakerFilter'], string][] {
    return [
      ['self-plus', t('自分＋判定不明', 'Me + unclassified')],
      ['self', t('自分のみ', 'Only me')],
      ['classified', t('自分＋他の人', 'Me + others')],
      ['all', t('すべての声', 'All voices')],
    ];
  }

  function microphoneOptions() {
    const card = el('div', 'even-card', select('mic', t('マイク', 'Microphone'), [
      ['glasses', t('G2 グラス', 'G2 glasses')], ['phone', t('スマートフォン', 'Phone')],
    ]));
    if (draft.mic === 'glasses') {
      const target = select('speakerFilter', t('録音対象', 'Record voices'), recordingTargets());
      target.classList.add('speaker-filter-row');
      card.append(target);
    }
    const help = draft.mic === 'phone' || draft.speakerFilter === 'all'
      ? t('周囲の声も録音します。', 'Nearby voices are included.')
      : draft.speakerFilter === 'classified'
        ? t('自分と他の人の声を録音し、話者を判定できない区間は無音にします。', 'Records your voice and other identified voices. Unclassified segments are muted.')
      : draft.speakerFilter === 'self'
        ? t('G2 が自分の声と判定した部分だけ録音します。', 'Records only speech G2 identifies as yours.')
        : t('声の取りこぼしを減らすため、話者を判定できなかった音声も録音します。周囲の声が入ることがあります。', 'Includes speech G2 cannot identify, so fewer words are lost. Nearby voices may be included.');
    card.append(el('div', 'speaker-filter-hint', small(help)));
    return card;
  }
  function voiceOptions() {
    const card = el('div', 'voice-options', microphoneOptions());
    const title = t('文字起こし先', 'Transcription service');
    const live = relayLiveVoice();
    const heading = el('h3', 'section-title', title); heading.id = 'voice-service';
    const choices = el('fieldset', 'relay-choices'); choices.setAttribute('aria-labelledby', heading.id);
    card.append(withHint(heading, title, () => el('dl', 'voice-help',
      el('dt', '', voiceTitle('soniox')), el('dd', '', t('音声認識はSonioxが行います。アプリは字幕を表示し、中継には確定した文字だけを送ります。', 'Soniox transcribes the audio. The app displays the captions and sends only the final text to your relay.')),
      el('dt', '', voiceTitle('muse')), el('dd', '', live
        ? t('録音中の音声を HTTPS 中継が文字起こしし、G2とスマホに字幕を表示します。Muse には確定した文字を送ります。', 'Your HTTPS relay transcribes audio as you speak and shows captions on G2 and your phone. Muse receives the final text.')
        : t('録音中の音声は中継に送りません。送信した音声の文字起こしが中継先から返ると、チャットに表示します。', 'Audio is not streamed to the relay while you speak. If the relay returns a transcript of your audio message, it appears in chat.')))));
    for (const mode of ['muse', 'soniox'] as const) {
      const input = el('input', 'even-radio'); input.type = 'radio'; input.name = 'voice'; input.value = mode; input.checked = draft.voice === mode;
      focusKey(input, `voice-${mode}`);
      input.addEventListener('change', () => { changed('voice', mode); render(); });
      const detail = mode === 'soniox' ? t('話している間、G2とスマホに字幕を表示', 'Show words on glasses and phone as you speak')
        : live ? t('HTTPS 中継でリアルタイム字幕', 'Live captions through your HTTPS relay')
          : t('送信時に音声ファイルを{relay}へ', 'Send the audio file to {relay} on submit', { relay: audioRelay() });
      choices.append(el('label', `relay-choice ${draft.voice === mode ? 'is-selected' : ''}`, icon(mode === 'soniox' ? 'glasses' : 'network'),
        el('span', 'choice-copy', el('strong', '', voiceTitle(mode)), el('span', '', detail)), input));
    }
    card.append(choices);
    if (draft.voice === 'soniox') card.append(el('div', 'even-card', sonioxSettings()));
    card.append(el('div', 'even-card', withHint(toggle(t('画像を使用', 'Enable images'), draft.images, value => { changed('images', value); if (!value) attachment = undefined; render(); }), t('画像を使用', 'Enable images'), t('Museからの画像をG2にも表示します。送信は中継側の対応時のみ利用できます。', 'Display images from Muse on G2 too. Sending images requires relay support.'))));
    return card;
  }
  function voiceReadiness(settings = draft) {
    try {
      const connection = resolveSonioxConnection(settings);
      const test = voiceTest?.signature === voiceSignature(settings) ? voiceTest : null;
      return { kind: test?.ok ? 'configured' : 'unknown', label: test?.ok ? t('Soniox 接続確認済み', 'Soniox connection verified') : t('音声接続は未確認', 'Voice connection not checked'), blocked: false, connection };
    } catch { return { kind: 'missing', label: sonioxAuthMode(settings) === 'api-key' ? t('Soniox APIキーを入力', 'Enter a Soniox API key') : t('文字起こしの接続設定が必要', 'Transcription connection needs setup'), blocked: true }; }
  }
  function sonioxSettings() {
    const mode = sonioxAuthMode(draft);
    const panel = el('div', 'soniox-settings form-card');
    panel.append(select('sonioxAuth', t('Soniox 接続方法', 'Soniox connection'), [['api-key', t('APIキーを入力', 'Enter API key')], ['token-server', t('一時キー発行サーバー', 'Temporary key server')]], undefined, mode));
    if (mode === 'api-key') {
      panel.append(withHint(field('sonioxApiKey', t('Soniox APIキー', 'Soniox API key'), '', true), t('APIキーの保存先', 'API key storage'),
        t('本人用のキーをEvenアプリの設定と端末バックアップに保存し、Sonioxへの接続にだけ使います。Muse・Gist・中継へは送りません。端末に保存しない場合は一時キー発行サーバーを選びます。', 'Your personal key is saved in Even app settings and the device backup, and used only to connect to Soniox. It is not sent to Muse, Gist or the relay. Choose a temporary key server to keep the key off this device.')),
        externalLink(t('APIキーを取得', 'Get an API key'), 'https://console.soniox.com/'));
    } else if (draft.relay !== 'gist' && !draft.sonioxTokenUrl.trim() && !sonioxDetailsOpen) {
      panel.append(el('div', 'connection-route', icon('network'), t('中継から一時キーを取得', 'Temporary key from your relay')),
        button(t('別のサーバーを使う', 'Use another server'), () => { sonioxDetailsOpen = true; render(); }, { secondary: true, className: 'full-width' }));
    } else {
      panel.append(field('sonioxTokenUrl', t('一時キー発行 URL', 'Temporary key endpoint'), 'https://relay.example.com/v1/soniox-token'), field('sonioxTokenAuth', t('発行サーバーのトークン', 'Token endpoint access token'), '', true), hostingKey('sonioxGatewayToken'), originSettings());
      if (draft.relay !== 'gist') panel.append(button(t('中継の接続設定を使う', 'Use the relay connection'), () => { for (const key of ['sonioxTokenUrl', 'sonioxTokenAuth', 'sonioxGatewayToken'] as const) changed(key, ''); sonioxDetailsOpen = false; render(); }, { secondary: true, className: 'full-width' }));
    }
    if (mode === 'token-server') panel.append(hint(t('一時キー発行サーバー', 'Temporary key server'), t('発行サーバーは長期キーを保管し、一時キーを発行します。音声はアプリからSonioxへ直接送ります。', 'The server keeps the long-lived key and issues temporary keys. Audio goes directly from the app to Soniox.')));
    const ready = voiceReadiness();
    const test = voiceTest?.signature === voiceSignature() ? voiceTest : null;
    const status = el('p', `voice-check-status ${test && !test.ok ? 'error' : ''}`, test?.message || ready.label); status.setAttribute('role', 'status');
    panel.append(status, withHint(button(working && feedbackLocation === 'voice' ? t('確認中…', 'Checking…') : t('Sonioxへの接続を確認', 'Check Soniox connection'), () => { void run(async () => {
      const settings = { ...draft }, checked = voiceSignature(settings); voiceTest = null;
      try { await checkSonioxConnection(settings); voiceTest = { signature: checked, ok: true, message: t('Soniox 接続確認済み', 'Soniox connection verified') }; }
      catch (error) {
        const code = error instanceof Error ? error.message : '';
        const message = code === 'Soniox 401' ? t('APIキーを確認してください。', 'Check your API key.') : code === 'Soniox 402' ? t('Sonioxの残高・利用上限を確認してください。', 'Check your Soniox balance and usage limits.') : t('Sonioxに接続できませんでした。設定を確認して再試行してください。', 'Could not connect to Soniox. Check the settings and retry.');
        voiceTest = { signature: checked, ok: false, message };
      }
    }, 'voice'); }, { icon: 'refresh', className: 'full-width', disabled: !editable() || ready.blocked }), t('Sonioxへの接続を確認', 'Check Soniox connection'),
      t('1秒の無音データで接続を確認します。マイクは使わず、Museにも送信しません。Sonioxの利用量に計上される場合があります。', 'Checks a session with one second of silence. No microphone is used and nothing is sent to Muse. This may count toward Soniox usage.')));
    return panel;
  }
  function promptPanel() {
    const panel = el('div', 'prompt-panel');
    panel.append(button(t('Muse に渡す設定手順', 'Setup instructions for Muse'), () => { promptOpen = !promptOpen; render(); }, { secondary: true, icon: 'copy', className: 'full-width' }));
    if (promptOpen) {
      const text = el('textarea', 'even-input prompt-text'); text.readOnly = true; text.value = museSetupPrompt(draft, relayLiveVoice()); text.rows = 8;
      text.setAttribute('aria-label', t('Muse に渡す設定手順', 'Setup instructions for Muse')); focusKey(text, 'prompt');
      panel.append(text, button(t('コピー', 'Copy'), () => { void run(async () => {
        try { await navigator.clipboard.writeText(text.value); uiNotice = t('コピーしました。Muse に貼り付けてください。', 'Copied. Paste it into Muse.'); }
        catch { const current = root.querySelector<HTMLTextAreaElement>('[data-focus="prompt"]'); current?.focus(); current?.select(); uiNotice = t('手順を選択しました。コピーしてください。', 'Instructions selected. Copy the text.'); }
      }); }, { icon: 'copy', secondary: true }), hint(t('Muse に渡す設定手順', 'Setup instructions for Muse'), t('選択中の方式から依頼文を作ります。キーや接続先は含めません。スペースとアバターはそれぞれの追加画面から依頼します。', 'The request follows your selected settings and excludes keys and endpoints. Request Spaces and an avatar from their own screens.')));
    }
    return panel;
  }
  function checkButton(location: 'connection' | 'voice' = 'connection', label = t('接続を確認', 'Check connection')) {
    return button(working && feedbackLocation === location ? t('確認中…', 'Checking…') : label, () => { void run(async () => {
      testResult = null;
      const checkedSettings = { ...draft }; const checkedSignature = signature(checkedSettings);
      const result = await controller.checkConnection(checkedSettings);
      testResult = result; testedSignature = checkedSignature;
    }, location); }, { icon: 'refresh', disabled: !editable(), className: 'full-width', highlighted: wizard ? !connectionChecked() : needsConnectionCheck() });
  }
  function checkSummary() {
    const box = el('div', 'check-summary');
    const feedback = notifications('connection'); if (feedback.childNodes.length) box.append(feedback);
    if (!testResult || testedSignature !== signature()) return box;
    const row = (label: string, result: string, success: boolean) => el('div', 'check-row', icon(success ? 'check' : 'pause'), el('span', '', label), el('span', 'check-value', result));
    box.append(row(t('中継サーバー', 'Relay'), t('応答あり', 'Responding'), true));
    if (draft.relay === 'gadget') box.append(row('Muse Gadget', testResult.device?.connected ? t('オンライン', 'Online') : t('接続待ち', 'Waiting'), Boolean(testResult.device?.connected)));
    if (draft.voice === 'soniox') { const readiness = voiceReadiness(); box.append(row('Soniox', readiness.label, readiness.kind === 'configured')); }
    box.append(row(t('メッセージ', 'Messages'), String(testResult.messages.length), true), row(t('スペース', 'Spaces'), String(testResult.spaces.length), true));
    return box;
  }
  function wizardContent() {
    const labels = [t('中継方式', 'Relay'), t('接続設定', 'Connection'), t('音声と画像', 'Voice & images'), t('接続確認', 'Check')];
    const content = el('main', 'page wizard-page');
    const progress = el('ol', 'setup-steps'); progress.setAttribute('aria-label', t('設定の手順', 'Setup steps'));
    labels.forEach((label, i) => { const li = el('li', i === step ? 'current' : i < step ? 'complete' : '', el('span', 'step-number', i < step ? icon('check') : String(i + 1)), el('span', '', label)); if (i === step) li.setAttribute('aria-current', 'step'); progress.append(li); });
    const sections: GuideSection[] = ['setup', 'connection', 'voice', 'connection'];
    content.append(progress, el('div', 'page-toolbar', el('h2', 'page-title', labels[step]), guideLink(t('セットアップガイド', 'Setup guide'), sections[step])));
    if (step === 0) content.append(relayChoice());
    if (step === 1) content.append(credentials());
    if (step === 2) content.append(voiceOptions(), flow());
    if (step === 3) content.append(flow(), promptPanel(), checkButton(), checkSummary(), hint(t('接続確認', 'Check'), t('中継の応答を確認します。Muse の返答は、設定後にメッセージを送って確認します。', 'This checks the relay. Send a message after setup to verify a Muse reply.')));
    content.append(notifications());
    const actions = el('div', 'wizard-actions');
    if (step > 0) actions.append(button(t('戻る', 'Back'), () => { step--; uiError = ''; render(); }, { secondary: true, icon: 'back', disabled: working }));
    if (step < 3) actions.append(button(t('次へ', 'Next'), () => {
      feedbackLocation = 'page';
      if (step === 1 && draft.relay === 'custom' && !draft.customRelayUrl.trim()) { uiError = t('ベースURLを入力してください。', 'Enter the base URL.'); render(); return; }
      if (step === 1 && draft.relay !== 'custom' && !(draft.relay === 'gist' ? draft.gistId.trim() && draft.githubToken.trim() : draft.relayUrl.trim() && draft.relayToken.trim())) { uiError = t('接続先とトークンを入力してください。', 'Enter the endpoint and access token.'); render(); return; }
      if (step === 2 && draft.voice === 'soniox' && ['missing', 'invalid'].includes(voiceReadiness().kind)) { uiError = t('Sonioxを設定するか、「{method}」を選んでください。', 'Set up Soniox or choose “{method}”.', { method: voiceTitle('muse') }); render(); return; }
      step++; uiError = ''; render();
    }, { icon: 'arrow', disabled: working }));
    else actions.append(button(t('保存して開く', 'Save and open'), () => { void run(async () => {
      await saveDraft(true); wizard = false; view = 'chat';
    }); }, { icon: 'check', highlighted: true, disabled: !editable() || !connectionChecked() }));
    content.append(actions, button(t('後で設定する', 'Set up later'), () => { wizard = false; view = 'chat'; render(); }, { secondary: true, className: 'quiet-button' }));
    return content;
  }
  function date(ts: number) {
    return new Date(ts * 1000).toLocaleString(resolveLocale(draft.language), { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function imagePreview(image: Attachment, className = '') {
    if (!/^image\/(png|jpeg|webp)$/.test(image.mime) || !/^[a-zA-Z0-9+/=\s]+$/.test(image.data_base64)) return el('span', 'even-help', t('この画像形式は表示できません。', 'This image format cannot be displayed.'));
    const img = el('img', `attachment-image ${className}`); img.src = `data:${image.mime};base64,${image.data_base64}`; img.alt = image.name || t('添付画像', 'Attached image'); return img;
  }
  function enableImages() {
    return el('div', '', small(t('画像を受信しました。画像の表示はオフです。', 'Image received. Image display is off.')),
      button(t('画像を有効にする', 'Enable images'), () => { void run(async () => {
        await controller.saveSettings({ ...controller.state.settings, images: true });
        uiNotice = t('画像を有効にしました。「グラスに表示」で開けます。', 'Images enabled. Open one with “Show on glasses”.');
      }); }, { secondary: true, icon: 'image', className: 'small-button', disabled: !editable() }));
  }
  function messageCard(message: Message) {
    const received = message.from.toLowerCase() !== 'you';
    const unread = !controller.state.readIds.includes(message.id) && received;
    const article = el('article', `message-card ${unread ? 'is-unread' : ''}`);
    const time = el('time', '', date(message.ts)); time.dateTime = new Date(message.ts * 1000).toISOString();
    const meta = el('div', 'message-meta', el('span', 'sender', message.from), time, received ? el('span', unread ? 'unread-mark' : 'read-mark', unread ? t('未読', 'Unread') : t('既読', 'Read')) : null);
    const fix = message.sentLocation;
    if (!received && fix) {
      const title = t('送信した位置', 'Sent location');
      const focus = `sent-location-${message.id}`;
      const pin = button(title, () => {
        help = { title, focus, content: () => {
          const details = el('dl', 'location-details',
            el('dt', '', t('緯度', 'Latitude')), el('dd', '', String(fix.latitude)),
            el('dt', '', t('経度', 'Longitude')), el('dd', '', String(fix.longitude)),
            el('dt', '', t('取得時刻', 'Captured at')), el('dd', '', new Date(fix.captured_at * 1000).toLocaleString(resolveLocale(draft.language))));
          if (fix.accuracy !== undefined) details.append(el('dt', '', t('測位精度', 'Location accuracy')), el('dd', '', `±${fix.accuracy} m`));
          return details;
        }};
        render();
      }, { icon: 'location', iconOnly: true, secondary: true, className: 'location-pin' });
      pin.setAttribute('aria-haspopup', 'dialog');
      meta.append(focusKey(pin, focus));
    }
    article.append(meta);
    article.append(el('p', 'message-body', message.text || (message.type === 'voice-note' ? t('音声メモ', 'Voice note') : t('画像', 'Image'))));
    if (!controller.state.settings.images && (message.image || message.image_file)) article.append(enableImages());
    if (controller.state.settings.images && message.image) article.append(imagePreview(message.image));
    else if (controller.state.settings.images && message.image_file) article.append(button(t('画像を読み込む', 'Load image'), () => { void run(() => controller.loadMessageImage(message.id)); }, { secondary: true, icon: 'image', disabled: !editable(), className: 'small-button' }));
    const actions = el('div', 'message-actions', button(t('グラスに表示', 'Show on glasses'), () => { void run(() => controller.showMessage(message.id)); }, { secondary: true, icon: 'glasses', className: 'small-button', disabled: !editable() }));
    if (unread) actions.append(button(t('既読にする', 'Mark read'), () => { void run(() => controller.markRead([message.id])); }, { secondary: true, icon: 'check', className: 'small-button', disabled: !editable() }));
    actions.append(button(t('非表示', 'Hide'), () => { void run(() => controller.hideMessages([message.id])); }, { secondary: true, className: 'small-button quiet-button hide-message', disabled: !editable() }));
    article.append(actions); return article;
  }
  function visibleMessages() {
    const s = controller.state;
    return s.snapshot.messages.filter(message => !s.hiddenIds.includes(message.id)).slice().sort((a, b) => b.ts - a.ts);
  }
  function historyCandidates(mode = historyMode) {
    const messages = visibleMessages();
    return mode === 'older' ? messages.slice(10) : messages.filter(message => controller.state.readIds.includes(message.id) || message.from.toLowerCase() === 'you');
  }
  function notConfigured() {
    const box = el('div', 'empty-state', icon('network'), el('h2', '', t('中継を設定してください', 'Set up a relay')),
      button(t('接続を設定', 'Set up connection'), () => { wizard = true; step = 0; render(); }, { icon: 'arrow' }));
    return box;
  }
  function chatContent() {
    const content = el('div', 'chat-content');
    const s = controller.state;
    const visible = visibleMessages();
    const unreadIds = unreadMessageIds(visible, s.readIds);
    const unread = el('span', 'muted', unreadIds.length ? t('{count} 件未読', '{count} unread', { count: unreadIds.length }) : t('すべて既読', 'All read'));
    unread.setAttribute('role', 'status');
    const toolbar = el('div', 'page-toolbar', el('h2', 'page-title', t('チャット', 'Chat')), unread,
      button(t('更新', 'Refresh'), () => { void run(() => controller.refresh()); }, { secondary: true, icon: 'refresh', className: 'small-button', disabled: !s.settings.configured || !editable() }));
    content.append(toolbar);
    if (!s.settings.configured) content.append(notConfigured());
    content.append(composerForm());
    if (s.recording || s.transcript) {
      const live = el('section', `recording-panel ${s.recording ? 'is-recording' : ''}`, el('div', 'recording-title', icon('mic'), el('span', '', s.recording ? t('録音中', 'Recording') : t('文字起こし', 'Transcript'))));
      const text = el('p', 'transcript', s.transcript || t('話してください', 'Start speaking')); text.setAttribute('aria-live', 'polite'); live.append(text);
      if (s.recording) live.append(button(t('取り消す', 'Cancel'), () => { void run(() => controller.cancelRecording()); }, { secondary: true, className: 'small-button' }));
      content.append(live);
    }
    if (s.settings.configured) {
      const actions = el('div', 'chat-history-actions',
        unreadIds.length ? button(t('全件既読にする', 'Mark all as read'), () => { void run(() => controller.markRead(unreadIds)); },
          { highlighted: true, icon: 'check', className: 'small-button', disabled: !editable() || s.persistence === 'unavailable' }) : null,
        button(t('履歴を整理', 'Manage history'), () => { historyOpen = true; render(); }, { secondary: true, className: 'small-button', disabled: !editable() || (!visible.length && !s.hiddenIds.length) }));
      content.append(el('div', 'history-toolbar', el('span', 'muted', t('新しい順', 'Newest first')), actions));
      if (!visible.length) content.append(el('div', 'empty-state', icon('chat'), el('h3', '', t('メッセージはありません', 'No messages yet')),
        s.hiddenIds.length ? button(t('非表示を戻す', 'Restore hidden messages'), () => { void run(() => controller.restoreHiddenMessages()); }, { secondary: true, icon: 'back', disabled: !editable() }) : null));
      else { const timeline = el('div', 'message-list'); visible.forEach(m => timeline.append(messageCard(m))); content.append(timeline); }
    }
    return content;
  }
  function composerForm() {
    const s = controller.state;
    const form = el('form', 'composer');
    const input = el('textarea', 'even-input composer-input'); input.value = composer; input.rows = 2; input.maxLength = 6000;
    input.placeholder = t('Muse にメッセージ', 'Message Muse'); input.setAttribute('aria-label', t('メッセージ', 'Message')); focusKey(input, 'composer');
    input.disabled = !s.settings.configured || s.recording;
    input.addEventListener('input', () => { composer = input.value; const send = form.querySelector<HTMLButtonElement>('[data-send]'); if (send) send.disabled = !s.settings.configured || !editable() || s.recording || (!composer.trim() && !attachment); });
    form.append(input);
    const presets = el('div', 'saved-prompt-buttons');
    s.settings.savedPrompts.forEach((value, slot) => {
      if (!value) return;
      const shortcut = button(`${slot+1}. ${value}`, () => { void run(() => controller.sendSavedPrompt(slot)); },
        {secondary:true, className:'small-button', disabled:!s.settings.configured || !editable() || s.recording});
      shortcut.title = value;
      presets.append(shortcut);
    });
    if (presets.childElementCount) form.append(presets);
    if (attachment) form.append(el('div', 'attachment-preview', imagePreview(attachment), button(t('画像を外す', 'Remove image'), () => { attachment = undefined; render(); }, { secondary: true, icon: 'close', className: 'small-button' })));
    const controls = el('div', 'composer-actions');
    const voice = s.settings.voice === 'soniox' ? voiceReadiness(s.settings) : null;
    const record = button(s.recording ? t('停止して送信', 'Stop and send') : t('音声', 'Voice'), () => { void run(() => controller.toggleRecording()); }, { secondary: !s.recording, icon: s.recording ? 'pause' : 'mic', disabled: !s.settings.configured || (!s.recording && (!editable() || Boolean(voice?.blocked))) });
    record.setAttribute('aria-pressed', String(s.recording)); controls.append(record);
    const canSendImages = s.settings.relay === 'gist' || s.snapshot.capabilities?.images === true;
    if (s.settings.images && canSendImages) {
      const imageDisabled = !s.settings.configured || !editable() || s.recording;
      for (const source of ['album', 'camera'] as const) controls.append(button(source === 'album' ? t('写真', 'Photo') : t('カメラ', 'Camera'), () => { void run(async () => { const picked = await controller.pickImage(source); if (picked) attachment = picked; }); }, { secondary: true, icon: source === 'album' ? 'image' : 'camera', className: 'small-button', disabled: imageDisabled }));
    }
    const location = button(t('現在地', 'Location'), () => {
      void run(() => controller.saveSettings({ ...controller.state.settings, shareLocation: !controller.state.settings.shareLocation }));
    }, { icon: 'location', iconOnly: true, className: 'location-pin', secondary: !s.settings.shareLocation, highlighted: s.settings.shareLocation, disabled: !editable() || !s.settings.configured || s.recording });
    location.setAttribute('aria-pressed', String(s.settings.shareLocation));
    location.title = t('現在地を中継先と共有', 'Share location with relay');
    controls.append(location);
    const send = button(t('送信', 'Send'), () => {}, { icon: 'send', disabled: !s.settings.configured || !editable() || s.recording || (!composer.trim() && !attachment), className: 'send-button' });
    send.type = 'submit'; send.dataset.send = ''; controls.append(send); form.append(controls);
    if (s.settings.shareLocation && !controller.hasChatLocation)
      form.append(small(t('現在地を取得できていません。このまま送信できます。', 'No recent location yet. You can still send.')));
    if (s.settings.configured && voice?.blocked) form.append(small(voice.label), button(t('音声設定を開く', 'Open voice settings'), openVoiceSettings, { secondary: true, icon: 'settings', className: 'small-button' }));
    if (s.settings.images && !canSendImages) form.append(withHint(el('p', 'composer-capability', icon('image'), t('画像は Muse からの受信のみ', 'Images from Muse only')), t('画像を送信', 'Send images'), capabilityHelp));
    form.addEventListener('submit', event => {
      event.preventDefault();if (!composer.trim() && !attachment) return;
      const submittedText=composer,submittedImage=attachment;
      void run(async () => {
        await controller.sendText(submittedText.trim(), submittedImage);
        if(composer===submittedText)composer='';
        if(attachment===submittedImage)attachment=undefined;
      });
    });
    return form;
  }
  function spaceCard(id: string, index: number) {
    const s = controller.state;
    const space = s.snapshot.spaces.find(item => item.id === id);
    const title = space?.title || t('未受信のスペース', 'Space not received');
    const card = el('article', 'even-card space-card');
    if (editingSpaces) card.append(el('h3', 'space-card-title', title));
    else card.append(button(title, () => { activeSpace = id; render(); }, { secondary: true, icon: 'arrow', className: 'space-open', disabled: !space }));
    const actions = el('div', 'space-actions', el('span', 'muted', space ? t('{count} 件', '{count} items', { count: space.items.length }) : id));
    if (editingSpaces) {
      const move = (offset: number) => { void run(async () => {
        const ids = [...controller.state.selectedSpaceIds], from = ids.indexOf(id), to = from + offset;
        if (from < 0 || to < 0 || to >= ids.length) return;
        [ids[from], ids[to]] = [ids[to]!, ids[from]!]; await controller.selectSpaces(ids);
      }); };
      const up = button('↑', () => move(-1), { secondary: true, className: 'small-button space-move', disabled: !editable() || index === 0 });
      up.setAttribute('aria-label', t('{name}を上へ', 'Move {name} up', { name: title }));
      const down = button('↓', () => move(1), { secondary: true, className: 'small-button space-move', disabled: !editable() || index === s.selectedSpaceIds.length - 1 });
      down.setAttribute('aria-label', t('{name}を下へ', 'Move {name} down', { name: title }));
      actions.append(up, down, button(t('削除', 'Remove'), () => { spaceToRemove = { id, title }; render(); }, { secondary: true, className: 'small-button danger-button', disabled: !editable() }));
    }
    card.append(actions);
    return card;
  }
  function spaceExamples(): SpaceSample[] {
    return spaceSamples(t);
  }
  function useSpaceExample(id: SpaceExample) {
    const sample = spaceExamples().find(item => item.id === id)!;
    spaceExample = id;
    spaceCreation = {name:sample.title, purpose:sample.purpose, formats:[...sample.formats], controls:sampleControls(sample), example:sample.space};
  }
  function samplePicker(id: SpaceExample, change: (id:SpaceExample) => void) {
    const title = t('例から始める', 'Start from an example');
    const picker = el('select', 'even-input');
    picker.setAttribute('aria-label', title); focusKey(picker, 'space-example');
    for (const sample of spaceExamples()) {
      const option = el('option', '', sample.title);
      option.value = sample.id; option.selected = sample.id === id; picker.append(option);
    }
    onSelect(picker, value => { change(value as SpaceExample); render(); });
    return el('label', 'field', el('span', 'field-label', title), picker);
  }
  function canCreateSpace() {
    return !!spaceCreation?.name.trim() && !!spaceCreation.purpose.trim()
      && (spaceCreation.formats.length > 0 || spaceCreation.controls.length > 0);
  }
  function spaceCreationField(key: 'name' | 'purpose', label: string) {
    const row = el('label', 'field', el('span', 'field-label', label));
    const input = key === 'purpose' ? el('textarea', 'even-input') : el('input', 'even-input');
    if (input instanceof HTMLTextAreaElement) input.rows = 3;
    input.value = spaceCreation![key]; input.maxLength = key === 'name' ? 60 : 400;
    input.setAttribute('aria-label', label); focusKey(input, `space-create-${key}`);
    input.addEventListener('input', () => {
      spaceCreation![key] = input.value;
      const next = root.querySelector<HTMLButtonElement>('[data-space-create]');
      if (next) next.disabled = !canCreateSpace();
    });
    row.append(input); return row;
  }
  function addToChatDraft(request: string): boolean {
    const next = composer.trim() ? `${composer}\n\n${request}` : request;
    if (next.length > 6000) { feedbackLocation = 'page'; uiError = t('下書きが長すぎます。コピーを使ってください。', 'Draft is too long. Use Copy.'); render(); return false; }
    composer = next; view = 'chat'; uiError = ''; uiNotice = t('下書きに追加しました。', 'Added to draft.'); feedbackLocation = 'page';
    return true;
  }
  function spaceAddContent() {
    const s = controller.state;
    const content = el('div', 'spaces-content');
    content.append(button(t('スペース一覧', 'All spaces'), () => { spaceAddPage = null; render(); }, { secondary: true, icon: 'back', className: 'quiet-button' }),
      el('h2', 'page-title', t('スペースを追加', 'Add a space')));
    if (spaceAddPage === 'choose') {
      content.append(el('div', 'space-add-choices',
        button(t('Museに作成を依頼', 'Ask Muse to create'), () => { if (!spaceCreation) useSpaceExample('dashboard'); spaceAddPage = 'create'; render(); }, { icon: 'chat', className: 'full-width' }),
        button(t('サンプルを見る', 'Browse examples'), () => { spaceAddPage = 'samples'; render(); }, { secondary: true, icon: 'spaces', className: 'full-width' }),
        button(t('受信済みから追加', 'Add an exported space'), () => { spaceAddPage = 'receive'; render(); }, { secondary: true, icon: 'spaces', className: 'full-width' })));
      return content;
    }
    if (spaceAddPage === 'samples') {
      const sample = spaceExamples().find(item => item.id === browsingExample)!;
      const card = el('section', 'even-card form-card', samplePicker(browsingExample, id => { browsingExample = id; }),
        small(sample.purpose), samplePreview(sample, t));
      content.append(card, button(t('この例を使う', 'Use this example'), () => {
        useSpaceExample(browsingExample); spaceAddPage = 'create'; render();
      }, { icon:'arrow', className:'full-width' }));
      return content;
    }
    const currentStep = spaceAddPage === 'register' ? 2 : spaceAddPage === 'receive' ? 1 : 0;
    const progress = el('ol', 'setup-steps space-add-steps'); progress.setAttribute('aria-label', t('スペース追加の手順', 'Steps to add a space'));
    [t('Museへ依頼', 'Ask Muse'), t('更新', 'Refresh'), t('追加', 'Add')].forEach((label, index) => {
      const item = el('li', index === currentStep ? 'current' : index < currentStep ? 'complete' : '', el('span', 'step-number', String(index + 1)), el('span', '', label));
      if (index === currentStep) item.setAttribute('aria-current', 'step'); progress.append(item);
    }); content.append(progress);
    if (spaceAddPage === 'create') {
      const form = el('div', 'even-card form-card');
      const presets = samplePicker(spaceExample, useSpaceExample);
      form.append(presets, spaceCreationField('name', t('名前', 'Name')), spaceCreationField('purpose', t('用途', 'Purpose')));
      const creation = spaceCreation!;
      const formats = el('fieldset', 'space-format-choices', el('legend', 'field-label', t('表示形式（複数選択）', 'Display formats (select any)')));
      const choices: [SpaceFormat, string][] = [
        ['list', t('リスト', 'List')], ['cards', t('カード', 'Cards')], ['text', t('テキスト', 'Text')],
        ['image', t('画像', 'Image')], ['status', t('数値・状態', 'Value or status')],
      ];
      const grid = el('div', 'space-format-grid');
      for (const [format, label] of choices) {
        const input = el('input'); input.type = 'checkbox'; input.checked = creation.formats.includes(format);
        focusKey(input, `format-${format}`);
        input.addEventListener('change', () => {
          creation.example = undefined;
          creation.formats = input.checked ? [...creation.formats, format] : creation.formats.filter(value => value !== format);
          render();
        });
        grid.append(el('label', 'space-format-option', input, el('span', '', label)));
      }
      formats.append(grid);
      if (creation.formats.includes('list') && creation.formats.includes('cards')) {
        formats.append(small(t('カード内にリストを表示します。', 'Lists appear inside cards.')));
      }
      if (creation.formats.includes('image') && !s.settings.images) {
        formats.append(small(t('画像表示はオフです。説明文を表示します。', 'Image display is off. Captions will be shown.')));
      }
      form.append(formats);
      const controls = el('fieldset', 'space-control-choices', el('legend', 'field-label', t('追加する操作（任意）', 'Controls (optional)')));
      const types: [SpacePromptControl, string][] = [['button', t('ボタン', 'Button')], ['slider', t('スライダー', 'Slider')], ['choice', t('選択肢', 'Choice')]];
      for (const [type, label] of types) {
        const row = toggle(label, creation.controls.includes(type), checked => {
          creation.example = undefined;
          creation.controls = checked ? [...creation.controls, type] : creation.controls.filter(value => value !== type);
          render();
        });
        focusKey(row.querySelector('input')!, `space-control-${type}`); controls.append(row);
      }
      if (!creation.formats.length && !creation.controls.length) controls.append(small(t('表示形式か操作を1つ以上選んでください。', 'Select at least one display format or control.')));
      form.append(controls); content.append(form);
      const next = button(t('依頼文を作る', 'Create request'), () => { spaceAddPage = 'prompt'; render(); }, { icon: 'arrow', className: 'full-width', disabled: !canCreateSpace() }); next.dataset.spaceCreate = '';
      content.append(el('div', 'wizard-actions', next));
    } else if (spaceAddPage === 'prompt') {
      const request = spacePrompt(s.settings, spaceCreation!);
      content.append(el('div', 'page-toolbar', el('h3', '', spaceCreation!.name), el('span', 'muted', relayName(s.settings.relay))));
      const text = el('textarea', 'even-input prompt-text'); text.readOnly = true; text.value = request; text.rows = 9; text.setAttribute('aria-label', t('Museへの依頼文', 'Request for Muse')); focusKey(text, 'space-prompt');
      content.append(text, el('div', 'space-prompt-actions',
        button(t('コピー', 'Copy'), () => { void run(async () => {
          try { await navigator.clipboard.writeText(request); uiNotice = t('コピーしました。Muse に貼り付けてください。', 'Copied. Paste it into Muse.'); }
          catch { const current = root.querySelector<HTMLTextAreaElement>('[data-focus="space-prompt"]'); current?.focus(); current?.select(); uiNotice = t('選択した内容をコピーしてください。', 'Copy the selected text.'); }
        }); }, { icon: 'copy', disabled: !editable() }),
        button(t('チャットの下書きへ', 'Add to chat draft'), () => {
          if (!addToChatDraft(request)) return;
          spaceAddPage = 'receive'; render();
        }, { highlighted: true, icon: 'chat' })));
      content.append(el('div', 'wizard-actions', button(t('編集', 'Edit'), () => { spaceAddPage = 'create'; render(); }, { secondary: true, icon: 'back' }),
        button(t('受信を確認', 'Check for received spaces'), () => { spaceAddPage = 'receive'; render(); }, { icon: 'arrow' })));
    } else {
      if (!s.settings.configured) { content.append(notConfigured()); return content; }
      const registrationFull = s.selectedSpaceIds.length >= 15;
      content.append(el('div', 'page-toolbar', el('span', 'muted', t('追加済み', 'Added')), el('span', 'muted', `${s.selectedSpaceIds.length} / 15`)));
      content.append(button(working ? t('確認中…', 'Checking…') : t('更新して受信', 'Refresh to receive'), () => { void run(async () => {
        await controller.refresh(); if (spaceAddPage === 'receive' || spaceAddPage === 'register') spaceAddPage = 'register';
      }); }, { icon: 'refresh', className: 'full-width', disabled: !editable() }));
      if (spaceAddPage === 'register') {
        if (!s.snapshot.spaces.length) content.append(el('div', 'empty-state', icon('spaces'), el('h3', '', t('受信したスペースはありません', 'No spaces received')), button(t('Museへの依頼文を作る', 'Create a request for Muse'), () => { if (!spaceCreation) useSpaceExample('dashboard'); spaceAddPage = 'create'; render(); }, { secondary: true, icon: 'chat' })));
        for (const space of s.snapshot.spaces) {
          const added = s.selectedSpaceIds.includes(space.id);
          content.append(el('article', 'even-card space-received', el('div', 'space-received-copy', el('h3', '', space.title), el('span', 'muted', t('{count} 件', '{count} items', { count: space.items.length }))),
            button(added ? t('追加済み', 'Added') : t('追加', 'Add'), () => { void run(() => controller.selectSpaces([...controller.state.selectedSpaceIds, space.id])); }, { secondary: added, icon: added ? 'check' : 'arrow', className: 'small-button', disabled: added || registrationFull || !editable() })));
        }
        content.append(button(t('完了', 'Done'), () => { spaceAddPage = null; editingSpaces = false; render(); }, { secondary: true, className: 'full-width' }));
      }
    }
    return content;
  }
  function spaceControl(space:Space,item:SpaceItem){
    const control=item.control!,s=controller.state,key=JSON.stringify([space.id,item.id]);
    const block=el('div','space-control');
    const disabled=Boolean(control.disabled)||!editable()||s.recording;
    const action=s.spaceAction?.spaceId===space.id&&s.spaceAction.itemId===item.id?s.spaceAction:undefined;
    const submit=(value?:number|string)=>{void run(()=>controller.submitSpaceAction(space.id,item.id,value));};
    if(control.type==='button')block.append(button(control.label||t('実行','Run'),()=>{
      if(control.confirm){spaceConfirm={spaceId:space.id,itemId:item.id,title:item.title,message:control.confirm};render();}
      else submit();
    },{disabled,className:'small-button'}));
    if(control.type==='slider'||control.type==='choice'){
      const signature=JSON.stringify({...control,value:undefined});
      let draftValue=spaceDrafts.get(key);
      if(draftValue?.signature!==signature){spaceDrafts.delete(key);draftValue=undefined;}
      if(draftValue?.value===control.value){spaceDrafts.delete(key);draftValue=undefined;}
      const value=draftValue?.value??control.value;
      const send=button(t('送信','Send'),()=>submit(spaceDrafts.get(key)?.value??control.value),{disabled,className:'small-button'});
      if(control.type==='slider'){
        const input=el('input','space-range');input.type='range';input.min=String(control.min);input.max=String(control.max);input.step=String(control.step);input.value=String(value);input.disabled=disabled;
        input.setAttribute('aria-label',item.title);focusKey(input,`space-${key}`);
        const output=el('output','space-value',`${value}${control.unit?' '+control.unit:''}`);
        input.addEventListener('input',()=>{const next=sliderValue(control,Number(input.value));spaceDrafts.set(key,{signature,value:next});output.textContent=`${next}${control.unit?' '+control.unit:''}`;});
        block.append(el('div','space-slider',el('div','space-value-row',output,el('span','muted',`${control.min}–${control.max}`)),input),send);
      }else{
        const input=el('select','even-input space-choice');input.disabled=disabled;input.setAttribute('aria-label',item.title);focusKey(input,`space-${key}`);
        const placeholder=el('option','',t('選択','Choose'));placeholder.value='';placeholder.disabled=true;input.append(placeholder);
        for(const option of control.options){const node=el('option','',option.title);node.value=option.id;input.append(node);}
        input.value=String(value??'');send.disabled=disabled||!input.value;
        onSelect(input,value=>{spaceDrafts.set(key,{signature,value});send.disabled=disabled;});block.append(input,send);
      }
    }
    if(control.type==='microphone'){
      const recording=action?.status==='recording';
      block.append(button(recording?t('録音を送信','Send recording'):t('録音を開始','Record voice'),()=>{
        if(recording)void run(()=>controller.toggleRecording());else submit();
      },{icon:'mic',disabled:recording?!s.recording||!editable():disabled,className:'small-button'}));
      if(recording)block.append(button(t('中止','Cancel'),()=>{void run(()=>controller.cancelRecording());},{secondary:true,className:'small-button'}));
      if(recording&&s.transcript)block.append(el('p','space-transcript',s.transcript));
    }
    if(control.disabled)block.append(el('span','muted',control.type==='unsupported'?t('未対応の操作','Unsupported control'):t('利用できません','Unavailable')));
    if(action){const notice=el('p',`space-action-status ${action.status==='error'?'error':''}`,action.message);notice.setAttribute('role',action.status==='error'?'alert':'status');block.append(notice);}
    return block;
  }
  function spacesContent() {
    if (spaceAddPage) return spaceAddContent();
    const s = controller.state;
    const content = el('div', 'spaces-content'); const space = s.snapshot.spaces.find(x => x.id === activeSpace);
    if (space) {
      content.append(button(t('スペース一覧', 'All spaces'), () => { activeSpace = ''; render(); }, { secondary: true, icon: 'back', className: 'quiet-button' }), el('div', 'page-toolbar', el('h2', 'page-title', space.title), button(t('Muse に更新を依頼', 'Ask Muse to refresh'), () => { void run(() => controller.requestSpace(space.id)); }, { secondary: true, icon: 'refresh', className: 'small-button', disabled: !editable() })));
      content.append(button(t('グラスに表示','Show on glasses'),()=>{void run(()=>controller.showSpace(space.id));},{secondary:true,icon:'glasses',className:'small-button'}));
      if (!space.items.length) content.append(el('div', 'empty-state', icon('spaces'), el('h3', '', t('項目はありません', 'No items yet'))));
      const items=el('div',space.layout==='cards'?'space-cards':'even-card space-list');content.append(items);
      for (const item of space.items) {
        const card = el('article', `${space.layout==='cards'?'even-card ':''}space-item`, el('h3', '', item.title));
        if (item.text) {
          const lines = item.text.trim().split(/\r?\n/);
          const body = lines.every(line => line.startsWith('• '))
            ? el('ul', 'message-body space-bullets', ...lines.map(line => el('li', '', line.slice(2))))
            : el('p', 'message-body', item.text);
          card.append(body);
        }
        if (!s.settings.images && (item.image || item.image_file)) card.append(enableImages());
        if (s.settings.images && item.image) card.append(imagePreview(item.image));
        else if (s.settings.images && item.image_file) card.append(button(t('画像を読み込む', 'Load image'), () => {
          void run(() => controller.loadSpaceImage(space.id, item.id));
        }, { secondary: true, icon: 'image', disabled: !editable(), className: 'small-button' }));
        if(item.control)card.append(spaceControl(space,item));
        else card.append(button(t('グラスに表示', 'Show on glasses'), () => { void run(() => controller.showSpace(space.id, item.id)); }, { secondary: true, icon: 'glasses', className: 'small-button' })); items.append(card);
      }
    } else {
      content.append(el('div', 'page-toolbar', el('h2', 'page-title', t('スペース', 'Spaces')),
        button(t('追加', 'Add'), () => { spaceAddPage = 'choose'; editingSpaces = false; render(); }, { icon: 'spaces', className: 'small-button' }),
        button(t('更新', 'Refresh'), () => { void run(() => controller.refresh()); }, { secondary: true, icon: 'refresh', className: 'small-button', disabled: !s.settings.configured || !editable() })));
      if (!s.settings.configured) content.append(notConfigured());
      else if (!s.selectedSpaceIds.length) content.append(el('div', 'empty-state', icon('spaces'), el('h3', '', t('スペースはまだありません', 'No spaces yet')),
        el('p', 'space-add-flow', t('Museへ依頼 → 更新 → 追加', 'Ask Muse → Refresh → Add')),
        button(t('スペースを追加', 'Add a space'), () => { spaceAddPage = 'choose'; render(); }, { icon: 'arrow' })));
      else {
        content.append(el('div', 'history-toolbar', el('span', 'muted', t('グラスと同じ順序', 'Same order on glasses')),
          button(editingSpaces ? t('完了', 'Done') : t('並べ替え・削除', 'Reorder / remove'), () => { editingSpaces = !editingSpaces; render(); }, { secondary: true, className: 'small-button', disabled: !editable() })));
        s.selectedSpaceIds.forEach((id, index) => content.append(spaceCard(id, index)));
      }
    }
    return content;
  }
  function spaceConfirmation(){
    const pending=spaceConfirm!;const dialog=el('dialog','tutorial-dialog');dialog.setAttribute('aria-labelledby','space-confirm-title');
    const title=el('h2','page-title',pending.title);title.id='space-confirm-title';
    dialog.append(title,el('p','message-body',pending.message),el('div','wizard-actions',
      button(t('戻る','Cancel'),()=>{spaceConfirm=undefined;render();},{secondary:true}),
      button(t('実行','Run'),()=>{spaceConfirm=undefined;void run(()=>controller.submitSpaceAction(pending.spaceId,pending.itemId));})));
    dialog.addEventListener('cancel',event=>{event.preventDefault();spaceConfirm=undefined;render();});return dialog;
  }
  function removeSpaceDialog() {
    const pending = spaceToRemove!;
    const dialog = el('dialog', 'tutorial-dialog'); dialog.setAttribute('aria-labelledby', 'remove-space-title');
    const title = el('h2', 'page-title', t('アプリから削除しますか？', 'Remove from the app?')); title.id = 'remove-space-title';
    dialog.append(title, el('p', 'message-body', pending.title), small(t('Museの元のスペースは残ります。受信済みから再追加できます。', 'The original space stays in Muse. You can add the exported space again.')),
      el('div', 'wizard-actions', button(t('戻る', 'Cancel'), () => { spaceToRemove = null; render(); }, { secondary: true }),
        button(t('削除', 'Remove'), () => { spaceToRemove = null; void run(async () => {
          await controller.selectSpaces(controller.state.selectedSpaceIds.filter(id => id !== pending.id));
          if (activeSpace === pending.id) activeSpace = '';
        }); }, { disabled: !editable() })));
    dialog.addEventListener('cancel', event => { event.preventDefault(); spaceToRemove = null; render(); }); return dialog;
  }
  // Keep the picker attached to the stable shell while relay polling refreshes settings.
  const motionPicker=el('input','');
  motionPicker.type='file';motionPicker.multiple=true;motionPicker.accept='image/png,image/jpeg,image/webp';motionPicker.hidden=true;
  shell.append(motionPicker);
  function chooseMotionFiles(kind:MotionKind,label:string) {
    motionPicker.value='';motionPicker.setAttribute('aria-label',label);
    motionPicker.onchange=()=>{
      const files=Array.from(motionPicker.files||[]);
      if(files.length) void run(async()=>{
        try {await controller.importMotion(kind,files);}
        catch {throw new Error(t('保存できませんでした。異なる名前の正方形画像16枚と端末の空き容量を確認してください。','Could not save. Check that you selected 16 square images with unique filenames and have free storage.'));}
      }, 'avatar');
    };
    motionPicker.click();
  }
  function artworkStatus(status: typeof controller.state.avatarStatus, local = false) {
    if (status === 'ready') return local ? t('端末に保存済み', 'Saved on device') : t('受信済み', 'Received');
    if (status === 'loading') return t('画像を読み込み中…', 'Loading image…');
    return status === 'error' ? t('取得できません', 'Could not load') : t('未受信', 'Not received');
  }

  function avatarCard(kind: MotionKind) {
    const state = controller.state;
    const home = kind === 'idle';
    const title = home ? t('ホーム', 'Home') : t('返信待ち', 'Waiting for reply');
    const selected = home ? state.settings.homeAvatar : state.settings.waitingAvatar;
    const display = avatarDisplay(state, kind);
    const still = t('静止画', 'Still avatar');
    const motion = home ? t('待機アニメーション', 'Idle animation') : t('作業アニメーション', 'Working animation');
    const off = home ? t('表示なし', 'Hidden') : t('テキストのみ', 'Text only');
    const name = (mode: Settings['homeAvatar']) => mode === 'animation' ? motion : mode === 'still' ? still : off;
    const heading = el('div', 'avatar-heading', el('div', '', el('h3', '', title),
      el('p', 'avatar-current', t('適用中 · {mode}', 'Applied · {mode}', { mode: name(display) }))));
    const art = display === 'animation' ? state.motions[kind].sheet : display === 'still' ? state.snapshot.profile?.avatar : undefined;
    if (art) {
      const preview = el('div', 'avatar-thumbnail');
      const img = el('img', display === 'animation' ? 'motion-sheet' : '');
      img.alt = ''; img.src = `data:${art.mime};base64,${art.data_base64}`;
      // Polling can rebuild the panel between frames. Keep the preview on one continuous timeline.
      if (display === 'animation') img.style.animationDelay = -(performance.now() % 4000) + 'ms';
      preview.append(img); heading.append(preview);
    }
    const choices = el('div', 'avatar-choices');
    choices.setAttribute('role', 'group'); choices.setAttribute('aria-label', title);
    const modes: Settings['homeAvatar'][] = home ? ['animation', 'still', 'off'] : ['animation', 'off'];
    for (const mode of modes) {
      const choice = button(name(mode), () => {
        if (mode === selected) return;
        const settings = { ...controller.state.settings };
        if (home) settings.homeAvatar = mode;
        else if (mode !== 'still') settings.waitingAvatar = mode;
        void run(() => controller.saveSettings(settings), 'avatar');
      }, { secondary: true, disabled: !editable() || !state.settings.images });
      choice.setAttribute('aria-pressed', String(mode === selected));
      focusKey(choice, `avatar-${kind}-${mode}`); choices.append(choice);
    }
    const card = el('section', 'even-card avatar-card', heading, choices);
    if (state.settings.images && selected !== display) {
      const status = selected === 'animation' ? artworkStatus(state.motions[kind].status) : artworkStatus(state.avatarStatus);
      card.append(small(t('{mode}の素材 · {status}', '{mode} artwork · {status}', { mode: name(selected), status })));
    }
    return card;
  }

  function avatarSettings() {
    const s = controller.state;
    const assets = el('div', 'even-card avatar-assets');
    if (s.settings.images) {
      const still = el('div', 'avatar-asset-heading', el('span', '', t('静止画', 'Still avatar')), el('span', 'muted', artworkStatus(s.avatarStatus)));
      if (s.snapshot.profile?.avatar) still.prepend(imagePreview(s.snapshot.profile.avatar, 'avatar-preview'));
      assets.append(still);
      for (const kind of motionKinds) {
        const motion = s.motions[kind];
        const name = kind === 'idle' ? t('ホームの待機モーション', 'Home idle animation') : t('返信待ちの作業モーション', 'Waiting animation');
        const row = el('div', 'avatar-asset', el('div', 'avatar-asset-heading', el('span', '', name), el('span', 'muted', artworkStatus(motion.status, motion.local))),
          button(t('連番画像16枚を選ぶ', 'Choose 16 frames'), () => chooseMotionFiles(kind, name), { secondary: true, icon: 'image', disabled: !editable() }));
        if (motion.local) row.append(button(t('Museからの画像に戻す', 'Use images from Muse'), () => {
          void run(async () => controller.useRelayMotion(kind), 'avatar');
        }, { secondary: true, disabled: !editable() }));
        assets.append(row);
      }
      assets.append(small(t('各4秒・16コマ。Museから自動受信するか、01〜16の正方形画像をファイル名順に取り込めます。','Each loop plays 16 frames in 4 seconds. Receive it from Muse or import square images numbered 01–16.')));
    }
    assets.append(button(t('Museにアバターを依頼', 'Ask Muse for avatar'), () => { avatarRequestOpen = avatarRequestOpen==='avatar'?undefined:'avatar'; render(); }, { secondary: true, icon: 'copy', className: 'full-width' }));
    assets.append(button(t('Museにアニメーションを依頼', 'Ask Muse for animations'), () => {
      avatarRequestOpen=avatarRequestOpen==='motion'?undefined:'motion';render();
    }, {secondary:true,icon:'copy',className:'full-width'}));
    if (avatarRequestOpen) {
      const request = avatarRequestOpen==='avatar'?avatarPrompt(draft):animationPrompt(draft);
      const text = el('textarea', 'even-input prompt-text'); text.readOnly = true; text.value = request; text.rows = 6; text.setAttribute('aria-label', t('Museへの依頼文', 'Request for Muse')); focusKey(text, 'avatar-prompt');
      assets.append(text, el('div', 'space-prompt-actions', button(t('コピー', 'Copy'), () => { void run(async () => {
        try { await navigator.clipboard.writeText(request); uiNotice = t('コピーしました。Muse に貼り付けてください。', 'Copied. Paste it into Muse.'); }
        catch { const current = root.querySelector<HTMLTextAreaElement>('[data-focus="avatar-prompt"]'); current?.focus(); current?.select(); uiNotice = t('選択した内容をコピーしてください。', 'Copy the selected text.'); }
      }); }, { icon: 'copy', disabled: !editable() }), button(t('チャットの下書きへ', 'Add to chat draft'), () => { if (addToChatDraft(request)) { render(); } }, { highlighted: true, icon: 'chat' })));
    }
    const applied = motionKinds.filter(kind => avatarDisplay(s, kind) !== 'off').length;
    const panel = el('div', 'avatar-settings');
    if (!s.settings.images) panel.append(el('div', 'even-card avatar-card',
      small(t('アバターを表示するには画像を有効にしてください。', 'Enable images to show your avatar.')),
      button(t('画像を有効にする', 'Enable images'), () => {
        void run(() => controller.saveSettings({ ...controller.state.settings, images: true }), 'avatar');
      }, { secondary: true, icon: 'image', disabled: !editable() })));
    else panel.append(small(t('画面ごとに表示を選ぶと、すぐに適用されます。', 'Select a display for each screen to apply it immediately.')));
    panel.append(avatarCard('idle'), avatarCard('working'), notifications('avatar'),
      settingsGroup('avatar-assets', t('素材の確認・取り込み', 'Manage artwork'), '', assets));
    return settingsGroup('avatar', t('アバターとアニメーション', 'Avatar & animation'),
      applied ? t('{count}画面に適用中', 'Applied to {count}/2 screens', { count: applied }) : t('表示なし', 'Hidden'), panel);
  }
  function headWakeSettings() {
    const title = t('頭上げ表示', 'Head-up display');
    const enable = toggle(t('頭を上げて表示', 'Raise head to wake'), draft.headWake, enabled => {
      changed('headWake', enabled);
      if (enabled && !draft.autoHideSeconds) changed('autoHideSeconds', 15);
      render();
    });
    const group = settingsGroup('head-wake', title, draft.headWake ? draft.headWakeAngle + '°' : t('オフ', 'Off'), el('div', 'even-card', enable));
    if (!draft.headWake) return group;
    const body = group.querySelector('.settings-group-body')!;
    const chart = headAngleDial(title, draft.headWakeAngle, angle => {
      changed('headWakeAngle', angle);
      scheduleRender();
    });
    body.append(el('div', 'even-card angle-card', chart, button(t('デフォルトにリセット', 'Reset to default'), () => {
      changed('headWakeAngle', defaults.headWakeAngle); render();
    }, {secondary:true, icon:'refresh', className:'small-button'})),
    el('div', '',
      button(measuringZero ? t('正面を向いて静止', 'Face forward and hold still') : t('0°位置を再調整', 'Recalibrate zero'), () => {
        measuringZero = true; calibrationStatus = ''; render();
        void controller.measureNeutralPitch().then(angle => {
          changed('neutralPitch', angle); calibrationStatus = t('0°を設定しました', 'Zero position set');
        }, () => { calibrationStatus = t('角度を取得できません', 'Angle unavailable'); })
          .finally(() => { measuringZero = false; render(); });
      }, {secondary: true, icon:'calibrate', disabled: measuringZero || !controller.state.glasses, className:'calibration-action'}),
      calibrationStatus ? el('output','even-help calibration-result',calibrationStatus) : null),
    el('div', 'even-card', toggle(t('表示と同時に録音', 'Record on wake'), draft.headWakeMic, value => { changed('headWakeMic', value); render(); })));
    return group;
  }
  function chatDestinationSettings() {
    if (draft.relay === 'gist') return;
    const connection = signature();
    const savedConnection = connection === signature(controller.state.settings);
    const snapshot = savedConnection && controller.state.connected ? controller.state.snapshot : undefined;
    const current = snapshot?.chat_destination;
    if (draft.relay === 'custom' && !current) return;

    const title = t('Muse のチャット先', 'Muse chat destination');
    if (!current) {
      const hint = !savedConnection ? t('先に中継の接続設定を保存してください。', 'Save the relay connection first.')
        : snapshot ? t('チャット先の切り替えには対応する中継が必要です。', 'Chat switching requires an updated relay.')
        : t('中継の接続を待っています。', 'Waiting for the relay connection.');
      return settingsGroup('destination', title, '', small(hint));
    }

    const labels = {
      default: t('中継専用サイドチャット', 'Dedicated relay side chat'),
      main: t('メインチャット', 'Main chat'),
      side: t('サイドチャットを指定', 'Specify a side chat'),
    };
    const currentSession = current.mode === 'side' ? current.session_id : '';
    const edit = destinationDraft?.connection === connection ? destinationDraft : { connection, mode: current.mode, session: currentSession };
    const supportsSwitching = snapshot.device?.chat_destinations === true;
    const modeLabel = t('チャット先', 'Chat destination');
    const picker = el('select', 'compact-select');
    focusKey(picker, 'chat-destination-mode'); picker.setAttribute('aria-label', modeLabel);
    for (const mode of ['default', 'main', 'side'] as const) {
      const option = el('option', '', labels[mode]);
      option.value = mode; option.selected = mode === edit.mode;
      option.disabled = mode !== 'default' && !supportsSwitching;
      picker.append(option);
    }
    picker.disabled = !editable();
    onSelect(picker, mode => {
      destinationDraft = { ...edit, mode: mode as ChatDestination['mode'] };
      uiError = ''; uiNotice = ''; render();
    });
    const card = el('div', 'even-card', el('label', 'even-row select-row chat-destination-row', el('span', 'even-row-label', modeLabel), picker));
    const session = edit.session.trim();
    if (edit.mode === 'side') {
      const label = t('サイドチャット ID', 'Side chat ID');
      const input = el('input', 'even-input');
      input.type = 'text'; input.value = edit.session; input.maxLength = 80; input.autocomplete = 'off';
      input.spellcheck = false; input.setAttribute('autocapitalize', 'none'); input.setAttribute('aria-label', label);
      input.disabled = !editable(); focusKey(input, 'chat-destination-session');
      input.addEventListener('input', event => {
        const field = event.currentTarget as HTMLInputElement;
        destinationDraft = { connection, mode: 'side', session: field.value };
        uiError = ''; uiNotice = ''; scheduleRender();
      });
      card.append(el('div', 'chat-destination-detail', el('label', 'field', el('span', 'field-label', label), input),
        small(t('Muse の session_id を入力します。未使用の ID では初回送信時にチャットが作成されます。',
          'Enter the Muse session_id. An unused ID creates a chat on the first send.'))));
    }
    if (!supportsSwitching) card.append(el('div', 'chat-destination-detail', small(t('切り替えには、チャット先の指定に対応するファームウェアまたはアダプターが必要です。',
      'Chat switching requires firmware or an adapter that supports it.'))));
    const changed = edit.mode !== current.mode || (edit.mode === 'side' && session !== currentSession);
    const applicable = edit.mode === 'default' || (supportsSwitching && (edit.mode === 'main' || /^[A-Za-z0-9-]{1,80}$/.test(session)));
    const apply = button(working && feedbackLocation === 'destination' ? t('反映中…', 'Applying…') : t('チャット先を適用', 'Apply chat destination'), () => {
      void run(async () => {
        await controller.setChatDestination(edit.mode === 'side' ? { mode: 'side', session_id: session } : { mode: edit.mode });
        destinationDraft = undefined;
        uiNotice = t('次に送るチャットから適用されます。', 'Applies to the next chat you send.');
      }, 'destination');
    }, { icon: 'check', className: 'full-width', disabled: !editable() || !changed || !applicable });
    return settingsGroup('destination', title, labels[current.mode], card, apply, notifications('destination'));
  }
  function widgetSettings() {
    const title = t('ダッシュボードウィジェット', 'Dashboard widget');
    const locale = resolveLocale(draft.language);
    const help = externalLink(t('ウィジェットの使い方', 'Widget setup and Muse request'),
      guideUrl + (locale === 'en' ? '' : locale + '/') + '#widget');
    if (directWidget) {
      const label = t('ウィジェットの読み取りキー', 'Widget read key');
      const input = el('input', 'even-input');
      input.type = 'password'; input.autocomplete = 'off'; input.value = widgetReadKey;
      input.maxLength = 128; input.spellcheck = false;
      input.setAttribute('aria-label', label); focusKey(input, 'widget-read-key');
      const save = button(t('読み取りキーを保存', 'Save read key'), () => {
        void run(async () => {
          await controller.saveWidgetReadKey(widgetReadKey.trim());
          widgetReadKey = '';
          uiNotice = t('保存しました。ダッシュボードに戻ってください。', 'Saved. Return to the Dashboard.');
        }, 'widget');
      }, { disabled: !widgetReadKey.trim() || !editable(), highlighted: true });
      input.addEventListener('input', () => { widgetReadKey = input.value; save.disabled = !input.value.trim() || !editable(); });
      const remove = button(t('読み取りキーを削除', 'Remove read key'), () => {
        void run(async () => {
          await controller.saveWidgetReadKey('');
          widgetReadKey = '';
          uiNotice = t('読み取りキーを削除しました。', 'Read key removed.');
        }, 'widget');
      }, { secondary: true, disabled: !editable() });
      return settingsGroup('widget', title, '', el('div', 'even-card',
        el('label', 'field', el('span', 'field-label', label), input), save, remove, notifications('widget'), help));
    }
    const options: [Settings['widgetSource'], string][] = [
      ['off', t('オフ', 'Off')],
      ['relay', t('チャットと同じ', 'Same as chat')],
      ['https', t('専用URL', 'Separate URL')],
    ];
    const saved = controller.state.settings;
    const changedSource = draft.widgetSource !== saved.widgetSource || draft.images !== saved.images ||
      (draft.widgetSource === 'https' ? draft.widgetUrl !== saved.widgetUrl || draft.widgetToken !== saved.widgetToken
        : signature() !== signature(saved));
    const status = controller.state.widgetStatus;
    const statusText = status?.status === 'ready' ? t('同期済み · {title}', 'Synced · {title}', { title: status.title ?? '' })
      : status?.status === 'empty' ? t('公開された内容がありません。Muse にウィジェットの更新を依頼してください。', 'Nothing has been published. Ask Muse to update the widget.')
      : status?.status === 'error' ? t('ウィジェットを取得できませんでした。配信元と公開内容を確認してください。', 'Could not fetch the widget. Check the source and its published content.')
      : status?.status === 'storage-error' ? t('Even アプリにウィジェットを保存できませんでした。', 'Could not save the widget in the Even app.')
      : status?.status === 'syncing' ? t('同期中…', 'Syncing…') : '';
    const canSync = draft.widgetSource === 'https' || (draft.widgetSource === 'relay' && saved.configured);
    const saveHint = changedSource ? t('同期する前に設定を保存してください。', 'Save settings before syncing.')
      : draft.widgetSource === 'relay' && !saved.configured ? t('先にチャットの接続を設定してください。', 'Set up the chat connection first.') : '';
    const statusMessage = draft.widgetSource !== 'off' && (saveHint || (!changedSource && statusText))
      ? el('p', 'even-help', saveHint || statusText) : null;
    statusMessage?.setAttribute('role', 'status');
    const sourceLabel = options.find(([source]) => source === draft.widgetSource)?.[1] ?? '';
    return settingsGroup('widget', title, sourceLabel,
      el('div', 'even-card form-card widget-panel', select('widgetSource', t('表示元', 'Widget source'), options),
        draft.widgetSource === 'https' ? field('widgetUrl', t('ウィジェットの HTTPS URL', 'HTTPS widget URL'), 'https://relay.example.com/v1/widget') : null,
        draft.widgetSource === 'https' ? field('widgetToken', t('ウィジェットのアクセスキー（任意）', 'Widget access key (optional)'), '', true) : null,
        statusMessage,
        draft.widgetSource !== 'off' ? button(t('ウィジェットを同期', 'Sync widget'), () => { void run(() => controller.syncWidget(), 'widget'); },
          { icon: 'refresh', secondary: true, disabled: !canSync || changedSource || !editable() || status?.status === 'syncing' }) : null,
        notifications('widget'), help));
  }
  function widgetNotificationSettings() {
    const status = controller.state.widgetNotificationStatus ?? 'off';
    const setup = status === 'off' || status === 'expired';
    const checking = status === 'checking' || status === 'unchecked';
    const linked = status === 'linked';
    const saved = controller.state.settings;
    const sourceReady = saved.widgetSource === 'https' || (saved.widgetSource === 'relay' && saved.configured);
    const label = status === 'off' ? t('未設定', 'Not set up') : status === 'expired' ? t('再設定が必要', 'Setup needed')
      : checking ? t('確認中…', 'Checking…') : linked ? t('連携済み', 'Linked')
      : status === 'waiting' ? t('連携待ち', 'Waiting to link') : t('確認できません', 'Status unavailable');
    const detail = setup && !sourceReady ? t('ウィジェットの表示元を選び、設定を保存してください。', 'Choose a widget source and save your settings.')
      : status === 'off' ? t('Museがウィジェットの更新をG2に知らせます。', 'Muse can alert you on G2 when the widget updates.')
      : status === 'waiting' ? t('EvenアプリでMuse Relayの通知を許可し、Muse Relayを一度閉じると連携されます。', 'Allow Muse Relay notifications in the Even app, then close Muse Relay to link.')
      : linked ? t('通知を受けたらMuse Relayを開くと、ウィジェットに最新の内容が表示されます。', 'Open Muse Relay after an alert to sync the latest widget content.') : '';
    const key = controller.widgetNotificationKey();
    const spec = 'https://github.com/3mintimer/muse-relay/blob/v' + releaseUpdate.to + '-beta.1/docs/';
    const japanese = resolveLocale(draft.language) === 'ja';
    const request = widgetAlertPrompt(japanese, spec + (japanese ? 'widgets.ja.md#muse-から更新通知を送る-api' : 'widgets.md#alert-api-for-muse'));
    const requestPreview = revealWidgetAlertPrompt ? el('textarea', 'even-input prompt-text') : null;
    if (requestPreview) {
      requestPreview.readOnly = true; requestPreview.rows = 6; requestPreview.value = request;
      requestPreview.setAttribute('aria-label', t('Museへの通知依頼文', 'Widget alert request for Muse'));
    }
    const muse = linked && key ? settingsGroup('widget-alert-muse', t('Museに通知を依頼', 'Ask Muse to send alerts'), '',
      small(t('通知用の鍵をMuseの秘密設定に保存し、依頼文に通知の条件と文面の希望を添えてください。', 'Save the alert key to Muse secret settings. Add your preferences for when to notify you and what to say.')),
      button(t('通知用の鍵をコピー', 'Copy alert key'), () => { void run(async () => {
        try {
          await navigator.clipboard.writeText(key);
          uiNotice = t('鍵をコピーしました。Museの秘密設定に保存してください。', 'Key copied. Save it in your Muse secret settings.');
        } catch { revealWidgetNotificationKey = true; }
      }, 'widget-alerts'); }, { secondary: true, icon: 'copy', disabled: !editable() }),
      revealWidgetNotificationKey ? copyValue(t('通知用の鍵', 'Alert key'), key, 'widget-alert-key', 'widget-alerts') : null,
      button(t('Museへの依頼文をコピー', 'Copy request for Muse'), () => { void run(async () => {
        try {
          await navigator.clipboard.writeText(request);
          uiNotice = t('コピーしました。Muse に貼り付けてください。', 'Copied. Paste it into Muse.');
        } catch { revealWidgetAlertPrompt = true; }
      }, 'widget-alerts'); }, { secondary: true, icon: 'copy', disabled: !editable() }), requestPreview) : null;
    const configure = setup || (status === 'unavailable' && !key) ? button(
      status === 'off' ? t('更新通知を設定', 'Set up widget alerts') : t('更新通知を再設定', 'Set up alerts again'),
      () => { void run(() => controller.configureWidgetNotifications(), 'widget-alerts'); }, { disabled: !editable() || !sourceReady }) : null;
    const refresh = status === 'waiting' || status === 'unavailable' || status === 'unchecked' ? button(
      t('連携状態を確認', 'Check glasses link'), () => { void controller.refreshWidgetNotificationStatus(); }, { secondary: true, disabled: !editable() }) : null;
    const test = linked ? button(t('テスト通知を送る', 'Queue a test alert'), () => { void run(async () => {
      const queued = await controller.testWidgetNotification();
      uiNotice = queued ? t('テスト通知を予約しました。Muse Relayを閉じてグラスを確認してください。', 'Test alert queued. Close Muse Relay and check your glasses.')
        : t('通知が待機中です。Muse Relayを閉じてグラスを確認してください。', 'An alert is already queued. Close Muse Relay and check your glasses.');
    }, 'widget-alerts'); }, { secondary: true, disabled: !editable() }) : null;
    const disconnect = status !== 'off' && !checking ? button(t('通知の連携を解除', 'Disconnect alerts'), () => { void run(async () => {
      await controller.disableWidgetNotifications();
      revealWidgetNotificationKey = false; revealWidgetAlertPrompt = false; settingsGroups.delete('widget-alert-muse');
      uiNotice = t('更新通知を解除しました。', 'Widget alerts turned off.');
    }, 'widget-alerts'); }, { secondary: true, className: 'quiet-button small-button widget-disconnect', disabled: !editable() }) : null;
    const group = settingsGroup('widget-alerts', t('G2への更新通知', 'G2 update alerts'), label, status === 'checking' ? null :
      el('div', 'even-card form-card widget-panel', detail ? small(detail) : null, configure, refresh, muse, test, disconnect, notifications('widget-alerts')));
    group.addEventListener('click', event => {
      if (!working && group.open && event.target instanceof Element && event.target.closest('summary') === group.firstElementChild) {
        void controller.refreshWidgetNotificationStatus();
      }
    });
    return group;
  }
  function settingsContent() {
    const content = el('div', 'settings-content', el('h2', 'page-title', t('設定', 'Settings')));
    const storage = controller.state.persistence;
    content.append(small(storage === 'native' ? t('保存先: Evenアプリ', 'Storage: Even app') : storage === 'local' ? t('保存先: この端末のバックアップ', 'Storage: device backup') : t('設定の保存先を確認できません', 'Settings storage is unavailable')));
    const micSummary = draft.mic === 'phone' ? t('スマートフォン', 'Phone')
      : 'G2 · ' + recordingTargets().find(([value]) => value === draft.speakerFilter)![1];
    content.append(settingsGroup('voice', t('音声と画像', 'Voice & images'), micSummary, voiceOptions()));
    content.append(settingsGroup('connection', t('接続', 'Connection'), relayName(draft.relay), relayChoice(), credentials(), checkButton(), checkSummary(), promptPanel(), el('div', 'even-card',
      select('pollSeconds', t('通常の受信間隔', 'Normal receive interval'), [[5, t('5 秒', '5 seconds')], [15, t('15 秒', '15 seconds')], [30, t('30 秒', '30 seconds')], [60, t('60 秒', '60 seconds')]]),
      draft.relay!=='gist'?el('div','even-row',el('span','even-row-label',t('送信後の受信間隔', 'Receive interval after sending')),el('span','muted',t('自動で1秒', '1 second automatically'))):null)));
    const destinationSettings = chatDestinationSettings();
    if (destinationSettings) content.append(destinationSettings);
    content.append(settingsGroup('location', t('現在地', 'Location'), draft.shareLocation ? t('オン', 'On') : t('オフ', 'Off'),
      toggle(t('現在地を中継先と共有', 'Share location with relay'), draft.shareLocation, value => { changed('shareLocation', value); render(); },
        t('メッセージはすぐに送信します。5分以内に取得した座標が Muse のチャットに表示されることがあります。', 'Chat sends immediately. Coordinates from the last five minutes can appear in your Muse conversation.')),
      ...(draft.shareLocation ? [select('locationIntervalMinutes', t('位置の取得間隔', 'Location update interval'),
        ([1, 3, 5] as const).map(minutes => [minutes, t('{minutes} 分', '{minutes} min', { minutes })]))] : [])));
    const chatLayout = select('chatLayout', t('チャット表示', 'Chat display'), [['exchange', t('入力と回答', 'Input & reply')], ['single', t('1件ずつ', 'One message at a time')]]);
    chatLayout.classList.add('chat-layout-row');
    const suggestions = select('suggestionMode', t('返信候補', 'Reply suggestions'), [
      ['off', t('オフ', 'Off')], ['auto', t('Museに任せる', 'Let Muse decide')], ['always', t('毎回候補を依頼', 'Ask every time')],
    ]);
    suggestions.classList.add('chat-layout-row');
    content.append(settingsGroup('glasses', t('G2 表示', 'G2 display'), draft.autoHideSeconds ? t('{seconds} 秒', '{seconds} seconds', {seconds: draft.autoHideSeconds}) : t('自動非表示オフ', 'Auto-hide off'), el('div', 'even-card',
      chatLayout, suggestions,
      ...(draft.suggestionMode !== 'off' && controller.state.connected && signature() === signature(controller.state.settings) &&
        !controller.state.snapshot.capabilities?.reply_suggestions ?
        [small(t('この中継は返信候補に未対応です。', 'This relay does not support reply suggestions.'))] : []),
      toggle(t('送信後にチャットへ戻る', 'Return to chat after sending'), draft.returnToChatAfterSend, value => { changed('returnToChatAfterSend', value); render(); }, t('チャット送信のみ', 'Chat messages only')),
      select('autoHideSeconds', t('自動で非表示', 'Auto-hide display'), [0, 5, 10, 15, 20, 25, 30].map(seconds => [seconds, seconds ? t('{seconds} 秒', '{seconds} seconds', { seconds }) : t('オフ', 'Off')]), () => { if (!draft.autoHideSeconds) changed('headWake', false); }),
      button(t('復帰操作を試す', 'Try restoring the display'), () => { tutorial = true; tutorialMode = 'chat'; tutorialStep = 4; tutorialDemo = false; render(); }, { secondary: true, icon: 'help', className: 'full-width' }))));
    content.append(headWakeSettings(), avatarSettings());
    content.append(widgetSettings());
    if (!directWidget) content.append(widgetNotificationSettings());
    content.append(settingsGroup('display', t('テーマと言語', 'Theme & language'), draft.language === 'system' ? t('端末に合わせる', 'Follow phone') : languageOptions().find(([id]) => id === draft.language)![1], el('div', 'even-card',
      select('theme', t('テーマ', 'Theme'), [['system', t('システム', 'System')], ['light', t('ライト', 'Light')], ['dark', t('ダーク', 'Dark')]], theme),
      select('language', t('表示言語', 'Language'), languageOptions()))));
    content.append(settingsGroup('controls', t('使い方', 'Controls'), t('ガイド・操作練習', 'Guides & practice'), el('div', 'even-card',
      el('div', 'guide-links',
        guideLink(t('セットアップガイド', 'Setup guide'), 'setup'),
        guideLink(t('中継の作り方', 'Build a relay'), 'relay'),
        guideLink(t('要望・不具合を送る', 'Send feedback'), 'feedback')),
      button(t('グラス操作を試す', 'Try the glasses controls'), () => { tutorial = true; tutorialMode = 'chat'; tutorialStep = 0; tutorialDemo = false; render(); }, { secondary: true, icon: 'help', className: 'full-width' }),
      button(t('スペース操作を試す', 'Try the space controls'), () => { tutorial = true; tutorialMode = 'spaces'; tutorialStep = 0; tutorialDemo = false; render(); }, { secondary: true, icon: 'spaces', className: 'full-width' }),
      button(t('接続ウィザードを開く', 'Open setup wizard'), () => { wizard = true; step = 0; render(); }, { secondary: true, icon: 'network', className: 'full-width' }))));
    content.append(button(t('保存した接続情報を削除', 'Remove saved connection details'), () => { confirmForget = true; render(); }, { secondary: true, className: 'danger-button full-width' }));
    return content;
  }
  function settingsSaveBar() {
    const dirty = settingsDirty();
    const save = button(working && feedbackLocation === 'save' ? t('保存中…', 'Saving…') : t('設定を保存', 'Save settings'), () => {
      if (needsConnectionCheck()) {
        feedbackLocation = 'connection';
        uiError = t('変更した接続先を確認してください。', 'Check the changed connection first.');
        settingsGroups.add('connection'); render();
        root.querySelector('[data-group="connection"]')?.scrollIntoView({ block: 'start' });
        return;
      }
      void run(async () => {
        await saveDraft(draft.configured || connectionChecked());
        uiNotice = controller.state.notice;
      }, 'save');
    }, { disabled: !editable(), highlighted: dirty, icon: 'check', className: 'full-width' });
    return el('div', 'settings-save', notifications('save'), save);
  }
  function shortcutsContent() {
    const title = t('固定プロンプト','Saved prompts');
    const promptFields = draft.savedPrompts.map((value, slot) => {
      const label = el('label','field',el('span','field-label',t('プロンプト {n}','Prompt {n}',{n:slot+1})));
      const input = el('textarea','even-input');
      input.rows = 2; input.maxLength = 10000; input.value = value;
      focusKey(input, `setting-prompt-${slot}`);
      input.addEventListener('input', () => {
        changed('savedPrompts',draft.savedPrompts.map((old,index)=>index===slot?input.value:old));
        scheduleRender();
      });
      label.append(input);
      return label;
    });
    const save = button(t('プロンプトを保存','Save prompts'), () => { void run(async () => {
      await saveDraft(savedSettings.configured, {...savedSettings, savedPrompts:draft.savedPrompts});
      uiNotice = controller.state.notice;
    }, 'prompts'); }, {icon:'check', disabled:!editable() || !promptsDirty(), highlighted:promptsDirty()});
    return el('div','settings-content', el('h2','page-title',t('ショートカット','Shortcuts')),usageContent(),
      el('section','even-card form-card',el('h3','section-title',title),...promptFields,save,notifications('prompts')));
  }
  function usageContent() {
    const usage = controller.state.usage;
    const section = el('section','even-card form-card',el('div','page-toolbar',el('h3','section-title',t('使用状況確認','Usage')),
      button(usage ? t('更新','Refresh') : t('確認する','Check usage'),()=>{ void run(()=>controller.checkUsage()); },{secondary:true,icon:'refresh',className:'small-button',
        disabled:usage?.status === 'waiting' || !editable() || controller.state.recording || !controller.state.settings.configured})));
    if (!controller.state.settings.configured) section.append(notConfigured());
    else if (usage) {
      const result = el('p','message-body',usage.text || t('Muse の返信待ち','Waiting for Muse'));
      result.setAttribute('role',usage?.status==='error'?'alert':'status');
      section.append(result);
    }
    return section;
  }
  function navigation() {
    const nav = el('nav', 'even-bottom-bar app-nav'); nav.setAttribute('aria-label', t('アプリメニュー', 'App navigation'));
    for (const [name, label, nameIcon] of [['chat', t('チャット', 'Chat'), 'chat'], ['spaces', t('スペース', 'Spaces'), 'spaces'], ['shortcuts', t('ショートカット','Shortcuts'),'shortcuts'], ['settings', t('設定', 'Settings'), 'settings']] as const) {
      const b = button(label, () => {
        updatesOpen = false; view = name; uiError = ''; uiNotice = ''; render(); scrollArea.scrollTop = 0;
        refreshVisibleWidgetAlerts();
      }, { secondary: true, icon: nameIcon, className: `nav-button ${!updatesOpen && name === view ? 'is-current' : ''}` });
      if (!updatesOpen && name === view) b.setAttribute('aria-current', 'page'); nav.append(b);
    }
    return nav;
  }
  function refreshVisibleWidgetAlerts() {
    if (!document.hidden && !working && view === 'settings' && settingsGroups.has('widget-alerts')) {
      void controller.refreshWidgetNotificationStatus();
    }
  }
  function tutorialDialog() {
    const spaces = tutorialMode === 'spaces';
    const titles = spaces ? [t('リストで選択','Select from a list'),t('ボタンを実行','Run a button'),t('スライダーを調整','Adjust a slider'),t('カードを読む', 'Read a card'),t('ダブルタップで戻る','Double-tap to go back')]
      : [t('スワイプで移動','Swipe to navigate'),t('タップで開く','Tap to open'),t('長押しで話す','Hold to speak'),t('ダブルタップで戻る','Double-tap to go back'),t('非表示から戻る','Restore a hidden display')];
    const instructions = spaces ? [t('上下にスワイプして行を選び、タップ。Contextual Menu でリスト／カード表示を切り替えます。','Swipe to select a row, then tap. Switch list/card view in the contextual menu.'),t('タップで送信。確認画面があるボタンは、もう一度タップで実行します。','Tap to send. A button with confirmation needs another tap to run.'),t('上スワイプで増加、下で減少。タップで送信、ダブルタップで中止。','Swipe up to increase, down to decrease. Tap to send, double-tap to cancel.'),t('カードをタップすると続きを読めます。上下にスワイプすると別の項目に移ります。', 'Tap a card to read the next page. Swipe up or down to move between items.'),t('項目 → 項目一覧 → スペース一覧 → ホーム。カード表示では項目からスペース一覧へ戻ります。','Item → item list → Spaces → Home. Card view returns from an item to Spaces.')]
      : [t('ホームでは項目を選択。チャットでは前後のメッセージへ切り替えます。','On Home, select an item. In Chat, move between messages.'),t('ホームの「チャット」をタップで開きます。本文ではタップで次のページへ。','Tap Chat on Home to open it. Tap the message for its next page.'),t('長押しで話し、離すと送信します。上限は {seconds} 秒です。','Hold to speak, then release to send. Limit: {seconds} seconds.',{seconds:120}),t('チャットからホームへ戻ります。ホームでは終了確認、録音中は中止です。','Return from Chat to Home. On Home, open the exit confirmation; while recording, cancel.'),t('Ring／タッチパッドの最初の操作 → 直前画面。長押し → 復帰して録音。','First Ring/touchpad input → previous screen. Hold → restore and record.')];
    const mock = spaces ? [t('今日の予定 · 3件\n要約する · 実行\n集中時間 · 25 分', 'Today · 3 events\nSummarize · Run\nFocus time · 25 min'),t('中継が受け付けました','Accepted by relay'),t('集中時間\n30 分\n[======----------]','Focus time\n30 min\n[======----------]'),t('今日の予定\n• 10:00 打ち合わせ\n• 14:00 図書館', 'Today’s schedule\n• 10:00 Meeting\n• 14:00 Library'),t('予定\n買い物\nメモ','Schedule\nShopping\nNotes')]
      : [t('Muse · 新しいメッセージ','Muse · New message'),t('メッセージの本文\nタップで次のページへ','Message text\nTap for the next page'),t('録音中…\n離すと送信','Recording…\nRelease to send'),[t('チャット','Chat'),t('スペース','Spaces'),t('設定','Settings')].join('\n'),t('メッセージの本文\nタップで次のページへ','Message text\nTap for the next page')];
    const dialog = el('dialog', 'tutorial-dialog'); dialog.setAttribute('aria-labelledby', 'tutorial-title');
    const close = button(t('閉じる', 'Close'), () => { tutorial = false; render(); }, { secondary: true, icon: 'close', className: 'small-button' });
    dialog.append(el('div', 'page-toolbar', el('span', 'muted', t('操作の練習・送信しません', 'Practice · nothing is sent')), close));
    const title = el('h2', 'page-title', titles[tutorialStep]); title.id = 'tutorial-title';
    const restoring = !spaces && tutorialStep === 4;
    const screen = el('div', `glasses-demo ${tutorialDemo ? 'demo-active' : ''}`, el('span', 'demo-label', 'G2'), el('p', '', tutorialDemo ? mock[tutorialStep] : restoring ? '' : t('タッチパッドを操作', 'Use the touchpad')));
    if (restoring && !tutorialDemo) screen.setAttribute('aria-label', t('G2 表示は非表示中', 'G2 display hidden'));
    screen.setAttribute('aria-live', 'polite');
    const gesture = spaces ? ['swipe', 'tap', 'swipe', 'tap', 'double'][tutorialStep] : ['swipe', 'tap', 'hold', 'double', 'tap'][tutorialStep];
    const tap = button(gesture === 'swipe' ? t('↑ スワイプ ↓', '↑ Swipe ↓') : gesture === 'hold' ? t('長押しを試す', 'Try holding') : gesture === 'double' ? t('ダブルタップを試す', 'Try a double-tap') : t('タップを試す', 'Try a tap'), () => { tutorialDemo = true; render(); }, { secondary: true, className: 'gesture-pad' });
    dialog.append(title, screen, small(instructions[tutorialStep]), tap, el('div', 'wizard-actions',
      button(t('前へ', 'Previous'), () => { tutorialStep--; tutorialDemo = false; render(); }, { secondary: true, disabled: tutorialStep === 0 }),
      button(tutorialStep === titles.length - 1 ? t('完了', 'Done') : t('次へ', 'Next'), () => { if (tutorialStep === titles.length - 1) tutorial = false; else tutorialStep++; tutorialDemo = false; render(); })));
    dialog.addEventListener('cancel', event => { event.preventDefault(); tutorial = false; render(); });
    return dialog;
  }
  function forgetDialog() {
    const dialog = el('dialog', 'tutorial-dialog'); dialog.setAttribute('aria-labelledby', 'forget-title');
    const h = el('h2', 'page-title', t('接続情報を削除しますか？', 'Remove connection details?')); h.id = 'forget-title';
    dialog.append(h, small(t('このアプリに保存した接続先とトークンを削除します。', 'Remove endpoints and access tokens stored in this app.')), el('div', 'wizard-actions', button(t('戻る', 'Cancel'), () => { confirmForget = false; render(); }, { secondary: true }), button(t('削除', 'Remove'), () => { confirmForget = false; void run(async () => { await controller.clearCredentials(); draft = { ...controller.state.settings }; testResult = null; testedSignature = ''; wizard = true; step = 0; }); })));
    dialog.addEventListener('cancel', event => { event.preventDefault(); confirmForget = false; render(); }); return dialog;
  }
  function historyDialog() {
    const dialog = el('dialog', 'tutorial-dialog history-dialog'); dialog.setAttribute('aria-labelledby', 'history-title');
    const title = el('h2', 'page-title', t('履歴を整理', 'Manage history')); title.id = 'history-title';
    dialog.append(el('div', 'page-toolbar', title, button(t('閉じる', 'Close'), () => { historyOpen = false; render(); }, { secondary: true, icon: 'close', className: 'small-button' })),
      small(t('この端末で非表示にします。あとで戻せます。', 'Hide on this device. Restore at any time.')));
    const choices = el('fieldset', 'relay-choices', el('legend', 'sr-only', t('非表示にするメッセージ', 'Messages to hide')));
    for (const mode of ['older', 'read'] as const) {
      const count = historyCandidates(mode).length;
      const input = el('input', 'even-radio'); input.type = 'radio'; input.name = 'history-mode'; input.checked = historyMode === mode;
      focusKey(input, `history-${mode}`); input.addEventListener('change', () => { historyMode = mode; render(); });
      choices.append(el('label', `relay-choice ${historyMode === mode ? 'is-selected' : ''}`,
        el('span', 'choice-copy', el('strong', '', mode === 'older' ? t('最新10件を残す', 'Keep the latest 10') : t('既読を非表示', 'Hide read messages')), el('span', '', t('{count} 件を非表示', 'Hide {count} messages', { count }))), input));
    }
    const count = historyCandidates().length;
    dialog.append(choices, button(t('{count} 件を非表示', 'Hide {count} messages', { count }), () => {
      const ids = historyCandidates().map(message => message.id); historyOpen = false;
      void run(async () => { await controller.hideMessages(ids); uiNotice = t('{count} 件を非表示にしました。', 'Hidden {count} messages.', { count: ids.length }); });
    }, { className: 'full-width', disabled: !count || !editable() }),
    button(t('非表示をすべて戻す', 'Restore all hidden messages'), () => { historyOpen = false; void run(() => controller.restoreHiddenMessages()); }, { secondary: true, icon: 'back', className: 'full-width restore-history', disabled: !controller.state.hiddenIds.length || !editable() }));
    dialog.addEventListener('cancel', event => { event.preventDefault(); historyOpen = false; render(); }); return dialog;
  }
  // Keep the keyboard or native picker attached when a poll refreshes its surroundings.
  type FormField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
  function preserveFocusedField(current: HTMLElement, next: HTMLElement, input: FormField, nextInput: FormField): boolean {
    if (current === input) {
      if (input instanceof HTMLSelectElement && nextInput instanceof HTMLSelectElement) {
        if (input.innerHTML !== nextInput.innerHTML) return false;
        input.onchange = nextInput.onchange;
      } else if (!(input instanceof HTMLSelectElement) && !(nextInput instanceof HTMLSelectElement)) {
        input.placeholder = nextInput.placeholder;
      } else return false;
      if (input.value !== nextInput.value) input.value = nextInput.value;
      input.disabled = nextInput.disabled;
      input.setAttribute('aria-label', nextInput.getAttribute('aria-label') || '');
      return true;
    }
    const currentBranch = Array.from(current.children).find(child => child.contains(input));
    const nextBranch = Array.from(next.children).find(child => child.contains(nextInput));
    if (!(currentBranch instanceof HTMLElement) || !(nextBranch instanceof HTMLElement)
      || !preserveFocusedField(currentBranch, nextBranch, input, nextInput)) return false;
    // The visibility toggle is bound to this password field. Keep them together.
    if (current.classList.contains('secret-field') && currentBranch === input) return true;
    current.className = next.className;
    if (current instanceof HTMLDetailsElement && next instanceof HTMLDetailsElement) current.open = next.open;
    for (const child of Array.from(current.childNodes)) if (child !== currentBranch) child.remove();
    let afterInput = false;
    for (const child of Array.from(next.childNodes)) {
      if (child === nextBranch) { afterInput = true; continue; }
      if (afterInput) current.append(child); else current.insertBefore(child, currentBranch);
    }
    return true;
  }
  function updateViewport(revealField: boolean) {
    const viewport = window.visualViewport;
    // WebViews can resize only the visual viewport while the keyboard is open.
    // Leave browser pinch zoom in control of the layout.
    if (viewport && viewport.scale === 1) {
      root.style.setProperty('--app-height', viewport.height + 'px');
      root.style.setProperty('--app-top', viewport.offsetTop + 'px');
    } else {
      root.style.removeProperty('--app-height');
      root.style.removeProperty('--app-top');
    }
    const field = document.activeElement;
    if (!revealField || (viewport && viewport.scale !== 1) || !scrollArea.contains(field)
      || !(field instanceof HTMLTextAreaElement || (field instanceof HTMLInputElement && ['text', 'password'].includes(field.type)))) return;
    const bounds = scrollArea.getBoundingClientRect();
    const input = field.getBoundingClientRect();
    const actions = field.closest('.composer')?.querySelector('.composer-actions')?.getBoundingClientRect();
    const bottom = actions && actions.bottom - input.top <= bounds.height - 24 ? actions.bottom : input.bottom;
    if (bottom > bounds.bottom - 12) scrollArea.scrollTop += bottom - bounds.bottom + 12;
    else if (input.top < bounds.top + 12) scrollArea.scrollTop += input.top - bounds.top - 12;
  }
  function scheduleViewportUpdate() {
    cancelAnimationFrame(viewportFrame);
    viewportFrame = requestAnimationFrame(() => updateViewport(true));
  }
  const followViewportPan = () => updateViewport(false);
  // Rebuilding a pressed button between pointerdown and click loses the tap.
  function pointerDown(event: PointerEvent) {
    if (event.isPrimary) pressedPointer = event.pointerId;
  }
  function finishPress(event?: PointerEvent) {
    if (event && event.pointerId !== pressedPointer) return;
    pressedPointer = null;
    if (deferredRender) scheduleRender();
  }
  function render() {
    if (pressedPointer !== null) { deferredRender = true; return; }
    deferredRender = false;
    theme();
    const focused = document.activeElement as HTMLElement | null;
    const pageKey = updatesOpen ? 'updates' : wizard ? 'setup-' + step : view === 'spaces' ? JSON.stringify([view, spaceAddPage, activeSpace]) : view;
    const samePage = pageKey === renderedPage;
    renderedPage = pageKey;
    const focus = samePage ? focused?.dataset.focus : undefined;
    const selection = focused && (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) ? [focused.selectionStart, focused.selectionEnd] as const : null;
    const content = el('div', 'app-content', header());
    const scroll = samePage ? scrollArea.scrollTop : 0;
    const oldDialog = shell.querySelector('dialog');
    let nav: HTMLElement | undefined;
    if (controller.state.settingsLoadFailed) content.append(el('div', 'form-card', small(controller.state.persistence === 'local'
      ? t('Even側の設定を読み込めませんでした。この端末のバックアップを表示しています。', 'Could not load settings from Even. Showing this device’s backup.')
      : t('設定を読み込めませんでした。保存済みの接続情報は変更していません。', 'Could not load settings. Stored connection details have not been changed.')),
      button(t('設定を再読み込み', 'Reload settings'), () => { void run(() => controller.reloadSettings()); }, { secondary: true, icon: 'refresh', disabled: !editable() })));
    if (updatesOpen) {
      content.append(updatesContent());
      if (!wizard) nav = navigation();
    } else if (controller.state.persistence === 'loading') {
      const loading = el('p', 'feedback', t('設定を読み込み中…', 'Loading settings…')); loading.setAttribute('role', 'status');
      content.append(el('main', 'page', loading));
    } else if (wizard) content.append(wizardContent());
    else {
      const page = el('main', 'page', status());
      if (view === 'shortcuts') page.append(shortcutsContent());
      else page.append(notifications(), view === 'chat' ? chatContent() : view === 'spaces' ? spacesContent() : settingsContent());
      content.append(page); nav = navigation();
    }
    const dialog = help ? helpDialog() : spaceConfirm ? spaceConfirmation() : spaceToRemove ? removeSpaceDialog() : tutorial ? tutorialDialog() : confirmForget ? forgetDialog() : historyOpen ? historyDialog() : null;
    const dialogScroll = dialog && dialog.getAttribute('aria-labelledby') === oldDialog?.getAttribute('aria-labelledby') ? oldDialog.scrollTop : 0;
    const currentContent = scrollArea.firstElementChild;
    const drafting = focused instanceof HTMLSelectElement || focus === 'composer' || focus === 'import-config' || focus?.startsWith('space-create-') || focus?.startsWith('setting-');
    const nextField = drafting && focus ? content.querySelector<FormField>(`[data-focus="${CSS.escape(focus)}"]`) : null;
    const preserved = !dialog && (focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement || focused instanceof HTMLSelectElement) && currentContent instanceof HTMLElement && nextField
      ? preserveFocusedField(currentContent, content, focused, nextField) : false;
    if (!preserved) scrollArea.replaceChildren(content);
    shell.querySelector('nav')?.remove();
    shell.querySelector('.settings-save')?.remove();
    if (nav && !updatesOpen && view === 'settings') shell.append(settingsSaveBar());
    if (nav) shell.append(nav);
    oldDialog?.remove();
    if (dialog) { shell.append(dialog); dialog.showModal(); }
    if (focus && !preserved && (!dialog || dialog.querySelector(`[data-focus="${CSS.escape(focus)}"]`))) {
      const target = root.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-focus="${CSS.escape(focus)}"]`);
      if (target) { target.focus({ preventScroll: true }); if (selection && selection[0] !== null && selection[1] !== null && typeof target.setSelectionRange === 'function') { try { target.setSelectionRange(selection[0], selection[1]); } catch { /* select / non-text input */ } } }
    }
    if (scrollArea.scrollTop !== scroll) scrollArea.scrollTop = scroll;
    if (dialog) dialog.scrollTop = dialogScroll;
  }
  const unsubscribe = controller.subscribe(() => {
    const nextSettings = controller.state.settings;
    if (nextSettings !== savedSettings) {
      if (signature(nextSettings) !== signature(savedSettings)) {
        composer = ''; attachment = undefined; activeSpace = ''; spaceAddPage = null;
        spaceConfirm = undefined; spaceDrafts.clear(); spaceToRemove = null; spaceCreation = null;
      }
      const wasClean = !settingsDirty();
      // Keep edits made after this write began, or edits unrelated to a glasses-side save.
      const baseline = submittedDraft ?? savedSettings;
      const nextDraft = { ...nextSettings };
      for (const key of settingKeys) {
        if (draft[key] !== baseline[key]) Object.assign(nextDraft, { [key]: draft[key] });
      }
      draft = nextDraft;
      savedSettings = nextSettings;
      if (wasClean && draft.configured) wizard = false;
    }
    scheduleRender();
  });
  root.addEventListener('focusin', scheduleViewportUpdate);
  root.addEventListener('pointerdown', pointerDown, true);
  window.addEventListener('pointerup', finishPress, true);
  window.addEventListener('pointercancel', finishPress, true);
  const cancelPress = () => finishPress();
  window.addEventListener('blur', cancelPress);
  window.visualViewport?.addEventListener('scroll', followViewportPan);
  window.visualViewport?.addEventListener('resize', scheduleViewportUpdate);
  window.addEventListener('resize', scheduleViewportUpdate);
  document.addEventListener('visibilitychange', refreshVisibleWidgetAlerts);
  updateViewport(false);
  render();
  return () => {
    unsubscribe(); cancelAnimationFrame(viewportFrame);
    root.removeEventListener('focusin', scheduleViewportUpdate);
    root.removeEventListener('pointerdown', pointerDown, true);
    window.removeEventListener('pointerup', finishPress, true);
    window.removeEventListener('pointercancel', finishPress, true);
    window.removeEventListener('blur', cancelPress);
    window.visualViewport?.removeEventListener('scroll', followViewportPan);
    window.visualViewport?.removeEventListener('resize', scheduleViewportUpdate);
    window.removeEventListener('resize', scheduleViewportUpdate);
    document.removeEventListener('visibilitychange', refreshVisibleWidgetAlerts);
    root.style.removeProperty('--app-height'); root.style.removeProperty('--app-top');
  };
}

import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { canDiscoverModels, chooseDetectedModel, createModelDiscovery, filterModels } from '@/lib/ai-models-client';
import { DEFAULT_MAX_TOKENS, TOKEN_LIMIT_OPTIONS, isValidMaxTokens } from '@/lib/ai-limits';
import { BottomSheet, Button, Icon, IconButton, InlineMessage, Section, Segmented, Spinner } from './ui';
import { haptic } from './preferences';

export interface SavedAIConfig { configured: boolean; baseUrl: string; model: string; maxTokens: number }
export interface IosSettingsProps { active?: boolean; onSaved?: (config: SavedAIConfig) => void; appearance?: ReactNode }
export interface SettingsState {
  active: boolean; loaded: boolean; loading: boolean; saving: boolean;
  baseUrl: string; apiKey: string; model: string; maxTokens: number;
  configured: boolean; savedBaseUrl: string;
  models: string[]; search: string; manual: boolean;
  discovery: 'idle' | 'waiting' | 'loading' | 'ready' | 'error'; discoveryError: string;
  message: string; messageTone: 'error' | 'success' | 'info';
}
export function isSettingsAddressAllowed(value: string): boolean {
  try {
    const url = new URL(value.trim());
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname.toLowerCase());
    return value.trim().length <= 2048 && (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
      && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}
export function canReuseSettingsKey(state: Pick<SettingsState, 'baseUrl' | 'configured' | 'savedBaseUrl'>): boolean {
  return isSettingsAddressAllowed(state.baseUrl) && canDiscoverModels(state.baseUrl, '', state.configured, state.savedBaseUrl);
}
/** Explicit saves only; an omitted key means reuse for the same origin, never read it back. */
export function settingsSavePayload(state: Pick<SettingsState, 'baseUrl' | 'apiKey' | 'model' | 'maxTokens' | 'configured' | 'savedBaseUrl' | 'manual' | 'models'>) {
  const baseUrl = state.baseUrl.trim(), apiKey = state.apiKey.trim(), model = state.model.trim();
  if (!isSettingsAddressAllowed(baseUrl)) throw new Error('请填写有效的 HTTPS 或本机 HTTP API 地址，不要包含密钥、查询参数或片段。');
  if (!model || !/^[a-zA-Z0-9][a-zA-Z0-9._:/@+-]{0,127}$/.test(model)) throw new Error('请选择模型，或填写有效的模型 ID。');
  if (!state.manual && !state.models.includes(model)) throw new Error('请从检测结果选择模型，或切换为手动填写。');
  if (!isValidMaxTokens(state.maxTokens)) throw new Error('生成上限应为 256–16384 之间的整数。');
  if (apiKey && (apiKey.length > 4096 || !/^[\x21-\x7e]+$/.test(apiKey))) throw new Error('请检查 API Key，不能包含空格或特殊控制字符。');
  if (!apiKey && !canReuseSettingsKey(state)) throw new Error('首次配置或更换服务来源时，请填写新的 API Key。');
  return { baseUrl, model, maxTokens: state.maxTokens, ...(apiKey ? { apiKey } : {}) };
}

/** A memory-only, independently testable session. No effects, fetch or storage on construction. */
export function createIosSettingsController(options: { debounceMs?: number; onSaved?: (config: SavedAIConfig) => void } = {}) {
  let state: SettingsState = { active: false, loaded: false, loading: false, saving: false,
    baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: '', maxTokens: DEFAULT_MAX_TOKENS,
    configured: false, savedBaseUrl: '', models: [], search: '', manual: false,
    discovery: 'idle', discoveryError: '', message: '', messageTone: 'info' };
  const listeners = new Set<() => void>();
  const discovery = createModelDiscovery();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let loadAbort: AbortController | undefined;
  let saveAbort: AbortController | undefined;
  let loadGeneration = 0;
  let saveGeneration = 0;
  let disposed = false;
  const patch = (values: Partial<SettingsState>) => {
    if (disposed) return;
    state = { ...state, ...values }; for (const listener of listeners) listener();
  };
  const cancelDiscovery = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined; discovery.cancel();
  };
  const ready = () => state.active && state.loaded && !state.loading && !state.saving
    && isSettingsAddressAllowed(state.baseUrl) && canDiscoverModels(state.baseUrl, state.apiKey, state.configured, state.savedBaseUrl);
  const discoverNow = () => {
    cancelDiscovery();
    if (!ready()) { patch({ discovery: 'idle' }); return; }
    patch({ discovery: 'loading', discoveryError: '' });
    void discovery.run(state.baseUrl, state.apiKey, models => {
      if (!state.active || disposed) return;
      patch({ models, model: state.manual ? state.model : chooseDetectedModel(state.model, models), discovery: 'ready', discoveryError: '' });
    }, error => { if (state.active && !disposed) patch({ discovery: 'error', discoveryError: error }); });
  };
  const scheduleDiscovery = () => {
    cancelDiscovery();
    if (!ready()) { patch({ discovery: 'idle' }); return; }
    patch({ discovery: 'waiting', discoveryError: '' });
    timer = setTimeout(discoverNow, options.debounceMs ?? 1000);
  };
  const load = async () => {
    loadAbort?.abort();
    const controller = new AbortController(); loadAbort = controller;
    const generation = ++loadGeneration;
    patch({ loading: true, message: '' });
    try {
      const response = await fetch('/api/ai-settings', { cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (controller.signal.aborted || generation !== loadGeneration || !state.active) return;
      if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : '无法读取 AI 设置。');
      // Deliberately ignore data.apiKey, even if an incorrect transport returns one.
      patch({ configured: data?.configured === true,
        baseUrl: typeof data?.baseUrl === 'string' && data.baseUrl ? data.baseUrl : state.baseUrl,
        savedBaseUrl: typeof data?.baseUrl === 'string' ? data.baseUrl : '',
        model: data?.configured && typeof data?.model === 'string' ? data.model : '',
        maxTokens: isValidMaxTokens(data?.maxTokens) ? data.maxTokens : DEFAULT_MAX_TOKENS });
    } catch (error) {
      if (!controller.signal.aborted && generation === loadGeneration && state.active) patch({ message: error instanceof Error ? error.message : '无法读取设置，请稍后重试。', messageTone: 'error' });
    } finally {
      if (!controller.signal.aborted && generation === loadGeneration && state.active) {
        loadAbort = undefined; patch({ loading: false, loaded: true }); scheduleDiscovery();
      }
    }
  };
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    setActive(active: boolean) {
      if (disposed || state.active === active) return;
      patch({ active });
      if (!active) {
        cancelDiscovery(); loadGeneration++; loadAbort?.abort(); loadAbort = undefined;
        saveGeneration++; saveAbort?.abort(); saveAbort = undefined;
        patch({ loading: false, saving: false, discovery: 'idle' });
      } else if (!state.loaded) void load(); else scheduleDiscovery();
    },
    changeBaseUrl(baseUrl: string) {
      cancelDiscovery();
      // Never send a typed old key to an edited destination, including a new URL on the same host.
      patch({ baseUrl, apiKey: '', model: '', models: [], search: '', discovery: 'idle', discoveryError: '', message: '' });
      scheduleDiscovery();
    },
    changeKey(apiKey: string) {
      cancelDiscovery(); patch({ apiKey, models: [], search: '', discovery: 'idle', discoveryError: '', message: '' }); scheduleDiscovery();
    },
    changeModel(model: string) { patch({ model, message: '' }); },
    selectModel(model: string) { if (state.models.includes(model)) patch({ model, manual: false, message: '' }); },
    setManual(manual: boolean) { patch({ manual, model: manual ? state.model : chooseDetectedModel(state.model, state.models), message: '' }); },
    changeSearch(search: string) { patch({ search }); },
    changeMaxTokens(maxTokens: number) { if (isValidMaxTokens(maxTokens)) patch({ maxTokens, message: '' }); },
    retryModels: discoverNow,
    retrySettings() { if (state.active && !state.loading && !state.saving) void load(); },
    async save(): Promise<SavedAIConfig | null> {
      if (!state.active || state.loading || state.saving || !state.loaded || disposed) return null;
      let payload: ReturnType<typeof settingsSavePayload>;
      try { payload = settingsSavePayload(state); }
      catch (error) { patch({ message: error instanceof Error ? error.message : '请检查输入。', messageTone: 'error' }); return null; }
      cancelDiscovery();
      const controller = new AbortController(); saveAbort = controller;
      const generation = ++saveGeneration;
      patch({ saving: true, discovery: 'idle', message: '' });
      try {
        const response = await fetch('/api/ai-settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: controller.signal });
        const data = await response.json();
        if (controller.signal.aborted || generation !== saveGeneration || !state.active) return null;
        if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : '保存失败，请检查输入。');
        const config: SavedAIConfig = { configured: data?.configured === true,
          baseUrl: typeof data?.baseUrl === 'string' && data.baseUrl ? data.baseUrl : payload.baseUrl,
          model: typeof data?.model === 'string' && data.model ? data.model : payload.model,
          maxTokens: isValidMaxTokens(data?.maxTokens) ? data.maxTokens : payload.maxTokens };
        patch({ apiKey: '', configured: config.configured, savedBaseUrl: config.baseUrl, baseUrl: config.baseUrl,
          model: config.model, maxTokens: config.maxTokens, message: '已保存在此设备。可以回到命盘开始解读。', messageTone: 'success' });
        options.onSaved?.(config);
        return config;
      } catch (error) {
        if (!controller.signal.aborted && generation === saveGeneration && state.active) patch({ message: error instanceof Error ? error.message : '保存失败，请稍后重试。', messageTone: 'error' });
        return null;
      } finally {
        if (!controller.signal.aborted && generation === saveGeneration) { saveAbort = undefined; patch({ saving: false }); }
      }
    },
    dispose() {
      if (disposed) return;
      cancelDiscovery(); loadGeneration++; loadAbort?.abort(); saveGeneration++; saveAbort?.abort();
      disposed = true; listeners.clear();
    },
  };
}

export default function IosSettings({ active = true, onSaved, appearance }: IosSettingsProps) {
  const savedRef = useRef(onSaved); savedRef.current = onSaved;
  const [controller] = useState(() => createIosSettingsController({ onSaved(config) { haptic('success'); savedRef.current?.(config); } }));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [modelsOpen, setModelsOpen] = useState(false);
  const id = useId();
  useEffect(() => { controller.setActive(active); return () => controller.setActive(false); }, [controller, active]);
  useEffect(() => { if (!active) setModelsOpen(false); }, [active]);
  const locked = state.loading || state.saving || !state.loaded;
  const reusable = canReuseSettingsKey(state);
  const ready = isSettingsAddressAllowed(state.baseUrl) && canDiscoverModels(state.baseUrl, state.apiKey, state.configured, state.savedBaseUrl);
  let canSave = !locked && active;
  try { settingsSavePayload(state); } catch { canSave = false; }
  const filtered = filterModels(state.models, state.search);
  const discoveryText = state.discovery === 'loading' ? '正在检测模型' : state.discovery === 'waiting' ? '等待输入完成' : state.discovery === 'ready'
    ? `发现 ${state.models.length} 个模型` : state.discovery === 'error' ? '检测未完成' : reusable ? '可留空沿用已保存的密钥' : '填写地址和 Key 后自动检测';
  const modelMode: 'detected' | 'manual' = state.manual ? 'manual' : 'detected';

  return <div className="ios-settings">
    {appearance}
    <div className="ios-settings-intro"><span className="ios-settings-eyebrow">YOUR AI CONNECTION</span><h2>按你的方式，连接 AI</h2><p>选择服务与模型。命盘始终由你决定何时发送。</p></div>
    <form onSubmit={event => { event.preventDefault(); void controller.save(); }} autoComplete="off" noValidate>
      <Section title="AI 服务" className="ios-settings-group" footer="仅在此设备加密保存。更改地址会清空尚未保存的 Key。">
        <div className="ios-settings-status-row"><span className="ios-settings-service-mark"><Icon name="server" size={23} /></span><div><strong>自定义服务</strong><span>HTTPS 或本机 HTTP · 兼容 OpenAI</span></div><span className={`ios-settings-pill ${state.configured ? 'ios-settings-pill-ready' : ''}`}>{state.configured ? '已保存' : '未配置'}</span></div>
        <label className="ios-settings-input-row" htmlFor={`${id}-url`}><span>API 地址</span><div className="ios-settings-input-wrap"><input id={`${id}-url`} aria-label="服务 API 地址" type="url" inputMode="url" placeholder="https://api.deepseek.com/v1" value={state.baseUrl} maxLength={2048} disabled={locked} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={event => controller.changeBaseUrl(event.target.value)} />{state.baseUrl && <IconButton type="button" label="清空 API 地址" icon="xmark" disabled={locked} onClick={() => controller.changeBaseUrl('')} />}</div></label>
        <label className="ios-settings-input-row" htmlFor={`${id}-key`}><span>API Key<small>{reusable ? '留空沿用' : '仅在此输入'}</small></span><div className="ios-settings-input-wrap"><input id={`${id}-key`} aria-label="API Key" type="password" name="ai-api-key" autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={4096} value={state.apiKey} placeholder={reusable ? '已安全保存，无需重新填写' : '输入你的 API Key'} disabled={locked} onChange={event => controller.changeKey(event.target.value)} />{state.apiKey && <IconButton type="button" label="清空尚未保存的 API Key" icon="xmark" disabled={locked} onClick={() => controller.changeKey('')} />}</div></label>
      </Section>
      <Section title="模型与生成" className="ios-settings-group" footer="检测仅请求模型列表，不发送命盘，也不生成内容。">
        <button className="ios-settings-row ios-settings-disclosure" type="button" disabled={locked} aria-label={`选择 AI 模型，${state.model || '尚未选择'}`} onClick={() => { setModelsOpen(true); haptic('selection'); }}><span className="ios-settings-row-icon"><Icon name="cpu" size={21} /></span><span>模型</span><strong className={state.model ? '' : 'ios-settings-placeholder'}>{state.model || '选择模型'}</strong><Icon name="chevron-right" size={15} /></button>
        <div className="ios-settings-discovery" role="status" aria-live="polite"><div>{state.discovery === 'loading' || state.discovery === 'waiting' ? <><Spinner label={discoveryText} /><span>{discoveryText}</span></> : <><span className={`ios-settings-status-dot ${state.discovery === 'ready' ? 'ios-settings-status-dot-ready' : ''}`} /><span>{discoveryText}</span></>}</div><Button type="button" variant="plain" disabled={locked || !ready || state.discovery === 'loading'} onClick={() => controller.retryModels()}>重新检测</Button></div>
        <label className="ios-settings-row" htmlFor={`${id}-budget`}><span className="ios-settings-row-icon"><Icon name="settings" size={21} /></span><span>生成上限</span><select id={`${id}-budget`} aria-label="单次生成上限 tokens" value={state.maxTokens} disabled={locked} onChange={event => { controller.changeMaxTokens(Number(event.target.value)); haptic('selection'); }}>
          {!TOKEN_LIMIT_OPTIONS.some(limit => limit === state.maxTokens) && <option value={state.maxTokens}>{state.maxTokens} tokens</option>}
          {TOKEN_LIMIT_OPTIONS.map(limit => <option key={limit} value={limit}>{limit.toLocaleString('en-US')} tokens{limit === DEFAULT_MAX_TOKENS ? ' · 推荐' : ''}</option>)}
        </select></label>
      </Section>
      <p className="ios-settings-budget-note">默认 4,096 tokens。推理与可见回答共享上限；提高上限可能增加费用。达到上限会停止，不会自动续写。</p>
      {state.discovery === 'error' && <InlineMessage tone="error">{state.discoveryError} 可重试或手动填写模型。</InlineMessage>}
      {state.loading && <div className="ios-settings-loading"><Spinner label="正在读取本机设置" /><span>正在读取本机设置</span></div>}
      {state.message && <InlineMessage tone={state.messageTone}>{state.message}</InlineMessage>}
      {state.loaded && state.messageTone === 'error' && !state.configured && <Button type="button" variant="plain" disabled={locked} onClick={() => controller.retrySettings()}>重新读取设置</Button>}
      <Button variant="primary" type="submit" icon={state.saving ? undefined : 'check'} className="ios-settings-save" disabled={!canSave}>{state.saving ? <><Spinner label="正在保存" />正在保存</> : '保存 AI 设置'}</Button>
    </form>
    <details className="ios-settings-privacy"><summary><span><Icon name="shield" size={19} />连接与隐私</span><Icon name="chevron-right" size={15} /></summary><div>
      <p>密钥由 iOS Keychain 加密保存在应用内，不会回显，也不会写入网页存储。应用直接连接你设置的服务，无需启动 Ubuntu。</p>
      <p>保存设置不会生成解读。点击解读并确认后，星曜、年龄、性别和问题才会发送给服务商，可能产生费用；命盘摘要不含姓名和出生地点。</p>
      <p>模型列表不保证聊天可用；首次解读才会验证接口。清除应用数据或卸载将丢失命盘与设置。</p>
    </div></details>
    <BottomSheet open={modelsOpen} onClose={() => setModelsOpen(false)} title="选择模型" description="检测列表或手动填写完整模型 ID" size="large" footer={<Button type="button" onClick={() => setModelsOpen(false)}>完成</Button>}>
      <div className="ios-settings-model-mode"><Segmented value={modelMode} onChange={mode => { controller.setManual(mode === 'manual'); haptic('selection'); }} label="模型输入方式" options={[{ value: 'detected', label: '检测列表' }, { value: 'manual', label: '手动填写' }]} /></div>
      {state.manual ? <div className="ios-settings-manual"><label htmlFor={`${id}-manual`}>模型 ID<input id={`${id}-manual`} aria-label="手动填写模型 ID" placeholder="例如 deepseek-chat" value={state.model} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={event => controller.changeModel(event.target.value)} /></label><p>使用服务商提供的完整名称，不会根据版本号自动猜选。</p></div> : <>
        <label className="ios-settings-search"><Icon name="search" size={19} /><input type="search" aria-label="搜索 AI 模型" placeholder="搜索模型" value={state.search} onChange={event => controller.changeSearch(event.target.value)} /></label>
        <div className="ios-settings-model-list">
          {filtered.map(model => <button type="button" key={model} className="ios-settings-model-option" aria-pressed={model === state.model} onClick={() => { controller.selectModel(model); setModelsOpen(false); haptic('selection'); }}><span>{model}</span>{model === state.model && <Icon name="check" size={21} />}</button>)}
          {!filtered.length && <div className="ios-settings-model-empty"><Icon name="cpu" size={36} /><strong>{state.models.length ? '没有匹配的模型' : '还没有模型列表'}</strong><p>{state.models.length ? '换个关键词试试。' : '填写地址和 Key 后自动检测，也可以手动填写。'}</p>{state.discovery === 'loading' && <Spinner label="正在检测" />}</div>}
        </div>
      </>}
    </BottomSheet>
  </div>;
}

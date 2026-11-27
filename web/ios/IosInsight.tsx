import { useEffect, useRef, useState } from 'react';
import type { Palace, ZiweiChart } from '@/lib/ziwei/types';
import { TOPIC_PROMPTS, originalPalacePrompt, originalSiHuaPrompt } from '@/lib/ai-original-prompts';
import { createTimeRequestGuard, timeContextKey, timeContextLabel, type AnalysisTimeContext } from '@/lib/ai-time-client';
import { readInterpretationStream } from '@/lib/ai-stream';
import { DEFAULT_MAX_TOKENS, isValidMaxTokens } from '@/lib/ai-limits';
import { Button, EmptyState, Icon, IconButton, InlineMessage, Spinner, Switch } from './ui';
import { haptic } from './preferences';

export interface IosInsightProps {
  chart: ZiweiChart | null;
  timeContext: AnalysisTimeContext;
  active: boolean;
  selectedPalace?: Palace | null;
  selectedSiHua?: { starName: string; siHua: string; view: 'mingpan' | 'daxian' | 'liunian' } | null;
  draftRevision?: number;
  settingsRevision?: number;
  onOpenSettings: () => void;
  onShowCurrentYear?: () => void;
}
interface Message { id: number; role: 'user' | 'assistant'; content: string; label?: string }
interface Pending { question: string; label?: string; content: string }
interface Failed extends Pending { error: string }
interface Settings { configured: boolean; model: string; maxTokens: number; baseUrl: string }
interface Running extends Pending { controller: AbortController; isCurrent: () => boolean }
const TOPICS = [
  { key: 'overview', label: '命格', icon: 'sparkles' }, { key: 'love', label: '感情', icon: 'heart' },
  { key: 'career', label: '事业', icon: 'briefcase' }, { key: 'wealth', label: '财运', icon: 'wallet' },
  { key: 'health', label: '健康', icon: 'activity' }, { key: 'personality', label: '性格', icon: 'person' },
] as const;

function Answer({ text }: { text: string }) {
  return <div className="ios-chat-answer">{text.split('\n').map((line, index) => {
    const heading = line.match(/^\s*(?:#{1,3}\s*)?\*\*(.*?)\*\*\s*$/);
    if (heading) return <h3 key={index}>{heading[1]}</h3>;
    if (!line.trim()) return <div key={index} className="ios-chat-paragraph-gap" />;
    return <p key={index}>{line.split(/(\*\*[^*]+\*\*)/g).map((part, piece) => part.startsWith('**') && part.endsWith('**')
      ? <strong key={piece}>{part.slice(2, -2)}</strong> : part)}</p>;
  })}</div>;
}
function Question({ content, label }: { content: string; label?: string }) {
  return <div className="ios-chat-question">{label ? <details>
    <summary>{label}<span>查看问题</span></summary><p>{content}</p>
  </details> : <p>{content}</p>}</div>;
}

export default function IosInsight({ chart, timeContext, active, selectedPalace, selectedSiHua,
  draftRevision, settingsRevision, onOpenSettings, onShowCurrentYear }: IosInsightProps) {
  const scopeKey = timeContextKey(timeContext);
  const guard = useRef<ReturnType<typeof createTimeRequestGuard> | null>(null);
  if (!guard.current) guard.current = createTimeRequestGuard();
  // Invalidate stale callbacks during render, before the scope-reset effect can run.
  guard.current.changeScope(scopeKey);
  const activeRef = useRef(active); activeRef.current = active;
  const mounted = useRef(true);
  const previousScope = useRef(scopeKey);
  const settingsReady = useRef(false);
  const observedSettingsRevision = useRef(settingsRevision);
  if (!active || observedSettingsRevision.current !== settingsRevision) settingsReady.current = false;
  observedSettingsRevision.current = settingsRevision;
  const running = useRef<Running | null>(null);
  const busy = useRef(false);
  const completed = useRef<Message[]>([]);
  const sequence = useRef(0);
  const lastDraftRevision = useRef<number | undefined>(undefined);
  const previousSettings = useRef<Settings | null>(null);
  const followBottom = useRef(true);
  const log = useRef<HTMLDivElement | null>(null);
  const composer = useRef<HTMLTextAreaElement | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pending, setPending] = useState<Pending | null>(null);
  const [failed, setFailed] = useState<Failed | null>(null);
  const [input, setInput] = useState('');
  const [draftLabel, setDraftLabel] = useState<string | undefined>();
  const [topic, setTopic] = useState<string>('overview');
  const [consent, setConsent] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [copyState, setCopyState] = useState<{ id: string; ok: boolean } | null>(null);

  function stop(message = '已停止解读，未完成内容不会用于后续对话。') {
    const request = running.current;
    if (!request) return;
    guard.current!.invalidate(); running.current = null; busy.current = false;
    request.controller.abort();
    setLoading(false); setPending(null);
    setFailed({ question: request.question, label: request.label, content: request.content, error: message });
    if (!request.label) setInput(request.question);
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false; guard.current!.invalidate();
      running.current?.controller.abort(); running.current = null; busy.current = false;
    };
  }, []);
  useEffect(() => {
    if (previousScope.current !== scopeKey) {
      previousScope.current = scopeKey;
      guard.current!.invalidate(); running.current?.controller.abort(); running.current = null; busy.current = false;
      completed.current = []; followBottom.current = true;
      setMessages([]); setPending(null); setFailed(null); setInput(''); setDraftLabel(undefined);
      setLoading(false); setError(''); setCopyState(null);
      setNotice('时间范围已切换。旧解读已清空，发送后才会按新范围解读。');
    } else if (!active) stop('离开解读页时已停止生成，已完成的对话仍保留。');
  }, [scopeKey, active]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    settingsReady.current = false; setSettingsLoading(true);
    fetch('/api/ai-settings', { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('settings');
      const value = await response.json();
      if (!mounted.current || controller.signal.aborted || !activeRef.current) return;
      const next: Settings = { configured: value.configured === true,
        model: typeof value.model === 'string' ? value.model.slice(0, 128) : '',
        baseUrl: typeof value.baseUrl === 'string' ? value.baseUrl : '',
        maxTokens: isValidMaxTokens(value.maxTokens) ? value.maxTokens : DEFAULT_MAX_TOKENS };
      const previous = previousSettings.current;
      if (previous && (previous.model !== next.model || previous.baseUrl !== next.baseUrl || previous.maxTokens !== next.maxTokens || previous.configured !== next.configured)) {
        stop('AI 设置已改变，旧请求已停止。'); setConsent(false);
        setNotice('AI 设置已更新，请确认当前模型和生成上限后重新同意发送。');
      }
      previousSettings.current = next; settingsReady.current = true;
      setSettings(next); setSettingsLoading(false); setError('');
    }).catch(() => {
      if (!mounted.current || controller.signal.aborted) return;
      settingsReady.current = false; setSettingsLoading(false);
      setError('无法读取本机 AI 设置，请打开设置检查后再试。');
    });
    return () => controller.abort();
  }, [active, settingsRevision]);
  useEffect(() => {
    if (draftRevision === undefined || lastDraftRevision.current === draftRevision) return;
    lastDraftRevision.current = draftRevision;
    if (!chart) return;
    if (selectedSiHua) {
      setInput(originalSiHuaPrompt(chart, selectedSiHua)); setDraftLabel(`${selectedSiHua.starName}化${selectedSiHua.siHua}解读`);
    } else if (selectedPalace) {
      setInput(originalPalacePrompt(selectedPalace)); setDraftLabel(`${selectedPalace.name}解读`);
    } else return;
    setError(''); setNotice('已准备所选项目的问题，点击发送才会调用模型。');
  }, [draftRevision, selectedPalace, selectedSiHua, chart]);
  useEffect(() => {
    if (!composer.current) return;
    composer.current.style.height = 'auto';
    composer.current.style.height = `${Math.min(composer.current.scrollHeight, 168)}px`;
  }, [input]);
  useEffect(() => {
    if (log.current && followBottom.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, pending, failed]);

  async function send(question: string, label?: string) {
    if (!activeRef.current || !chart || busy.current || !question.trim()) return;
    if (previousScope.current !== scopeKey) return;
    if (!consent) { setError('请先同意发送命盘与问题，并确认可能产生的模型费用。'); return; }
    if (!settingsReady.current || !settings?.configured) { setError('请先在 AI 设置中配置模型，等待本机设置读取完成。'); return; }
    if (question.length > 4000) { setError('问题过长，请缩短至 4000 字以内。'); return; }
    const controller = new AbortController();
    const guarded = guard.current!.begin(scopeKey);
    const request: Running = { question, label, content: '', controller,
      isCurrent: () => guarded() && mounted.current && activeRef.current && running.current === request };
    running.current = request; busy.current = true; followBottom.current = true;
    setLoading(true); setPending({ question, label, content: '' }); setFailed(null); setError(''); setNotice(''); setInput(''); setDraftLabel(undefined);
    haptic('impact');
    // Only completed pairs enter history. Templates and the typed question are sent verbatim.
    const history = completed.current.filter(message => message.content.trim()).slice(-6)
      .map(({ role, content }) => ({ role, content: content.slice(0, 3000) }));
    try {
      const response = await fetch('/api/interpret', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        signal: controller.signal, body: JSON.stringify({ chart, timeContext, messages: [...history, { role: 'user', content: question }] }) });
      if (!request.isCurrent()) { await response.body?.cancel(); return; }
      const answer = await readInterpretationStream(response, content => {
        if (!request.isCurrent()) return;
        request.content = content; setPending({ question, label, content });
      });
      if (!request.isCurrent()) return;
      const next: Message[] = [...completed.current,
        { id: ++sequence.current, role: 'user', content: question, label },
        { id: ++sequence.current, role: 'assistant', content: answer }];
      completed.current = next; setMessages(next); setPending(null); haptic('success');
    } catch (failure) {
      if (!request.isCurrent()) return;
      setPending(null); setFailed({ question, label, content: request.content,
        error: controller.signal.aborted ? '已停止解读，未完成内容不会用于后续对话。'
          : failure instanceof Error ? failure.message : '解读中断，请检查 AI 设置后手动重试。' });
      if (!label) setInput(question);
    } finally {
      if (request.isCurrent()) { running.current = null; busy.current = false; setLoading(false); }
    }
  }
  function openSettings() { stop('打开设置前已停止生成，已完成的对话仍保留。'); onOpenSettings(); }
  function chooseTopic(key: string, label: string) {
    if (busy.current) return;
    setTopic(key); haptic('selection'); void send(TOPIC_PROMPTS[key], `${label}解读`);
  }
  function sendInput() {
    const selected = TOPICS.find(item => item.key === topic)!;
    void send(input.trim() ? input : TOPIC_PROMPTS[topic], input.trim() ? draftLabel : `${selected.label}解读`);
  }
  async function copy(text: string, id: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard');
      await navigator.clipboard.writeText(text);
      if (!mounted.current || previousScope.current !== scopeKey) return;
      setCopyState({ id, ok: true }); haptic('success');
    } catch {
      if (!mounted.current || previousScope.current !== scopeKey) return;
      setCopyState({ id, ok: false }); setNotice('无法写入剪贴板，请长按解读文字手动复制。');
    }
  }
  function copyLabel(id: string) { return copyState?.id === id ? copyState.ok ? '已复制' : '手动复制' : '复制'; }

  if (!chart) return <div className="ios-insight ios-insight-empty">
    <EmptyState icon="sparkles" title="先起一张命盘" description="命盘准备好后，可选择主题或自己提问。AI 解读不会自动开始。"
      action={<Button variant="secondary" icon="settings" onClick={onOpenSettings}>配置 AI 模型</Button>} />
    <p className="ios-insight-caption">离线排盘无需模型密钥；AI 解读联网时可能按量收费。</p>
  </div>;

  return <section className="ios-insight" aria-label="AI 解读">
    <header className="ios-insight-header">
      <div className="ios-insight-title"><span className="ios-insight-symbol"><Icon name="sparkles" size={22} /></span>
        <div><h2>AI 解读</h2><p>从命盘出发，聊聊你的问题</p></div>
        <IconButton label="打开 AI 设置" icon="settings" onClick={openSettings} />
      </div>
      <div className="ios-insight-context">
        <button type="button" className="ios-insight-model" onClick={openSettings} aria-label="查看当前模型与生成上限">
          <span className={`ios-insight-status${settings?.configured ? ' ios-insight-status-ready' : ''}`} />
          <span>{settingsLoading ? '正在读取设置' : settings?.configured ? settings.model : '配置 AI 模型'}</span>
          <small>{settings?.maxTokens ?? DEFAULT_MAX_TOKENS} tokens</small><Icon name="chevron-right" size={14} />
        </button>
        <div className="ios-insight-scope"><Icon name="calendar" size={15} /><span>{timeContextLabel(timeContext)}</span>
          {onShowCurrentYear && <button type="button" onClick={() => { haptic('selection'); onShowCurrentYear(); }}>看今年</button>}
        </div>
      </div>
      <div className="ios-insight-topics" role="group" aria-label="解读主题">{TOPICS.map(item => <button
        key={item.key} type="button" aria-pressed={topic === item.key} disabled={loading || !active}
        onClick={() => chooseTopic(item.key, item.label)} className={`ios-insight-topic${topic === item.key ? ' ios-insight-topic-selected' : ''}`}>
        <Icon name={item.icon} size={16} />{item.label}
      </button>)}</div>
    </header>

    <div ref={log} className="ios-insight-conversation" role="log" aria-label="解读对话" aria-live="polite" aria-busy={loading}
      onScroll={() => { if (log.current) followBottom.current = log.current.scrollHeight - log.current.scrollTop - log.current.clientHeight < 96; }}>
      {!messages.length && !pending && !failed && <div className="ios-insight-welcome">
        <div className="ios-insight-welcome-icon"><Icon name="message-circle" size={32} /></div>
        <h3>想先了解哪一面？</h3><p>选一个主题，或写下你自己的问题。<br />确认发送后，才会开始生成。</p>
        <span>当前范围 · {timeContextLabel(timeContext)}</span>
      </div>}
      {messages.map(message => message.role === 'user'
        ? <article className="ios-chat-row ios-chat-row-user" key={message.id}><span className="ios-chat-sender">你</span><Question content={message.content} label={message.label} /></article>
        : <article className="ios-chat-row ios-chat-row-assistant" key={message.id}><span className="ios-chat-sender">AI · 文化解读</span>
          <div className="ios-chat-bubble"><Answer text={message.content} /></div><div className="ios-chat-actions">
            <Button variant="plain" icon={copyState?.id === String(message.id) && copyState.ok ? 'check' : 'copy'}
              onClick={() => void copy(message.content, String(message.id))}>{copyLabel(String(message.id))}</Button>
          </div></article>)}
      {pending && <><article className="ios-chat-row ios-chat-row-user"><span className="ios-chat-sender">你</span><Question content={pending.question} label={pending.label} /></article>
        <article className="ios-chat-row ios-chat-row-assistant" aria-live="off"><span className="ios-chat-sender">AI · 正在生成</span>
          <div className="ios-chat-bubble">{pending.content ? <Answer text={pending.content} /> : <Spinner label="正在连接模型…" />}</div>
        </article></>}
      {failed && <><article className="ios-chat-row ios-chat-row-user"><span className="ios-chat-sender">你</span><Question content={failed.question} label={failed.label} /></article>
        <article className="ios-chat-row ios-chat-row-assistant ios-chat-incomplete"><span className="ios-chat-sender">未完成 · 不用于后续对话</span>
          {failed.content && <div className="ios-chat-bubble"><Answer text={failed.content} /></div>}
          <InlineMessage tone="error">{failed.error}</InlineMessage><div className="ios-chat-actions">
            {failed.content && <Button variant="plain" icon="copy" onClick={() => void copy(failed.content, 'failed')}>{copyLabel('failed')}</Button>}
            <Button variant="plain" icon="edit" onClick={() => { setInput(failed.question); setDraftLabel(failed.label); setNotice('问题已放回输入框，编辑后需手动发送。'); }}>重新编辑</Button>
          </div>
        </article></>}
    </div>

    {error && <InlineMessage tone="error">{error}</InlineMessage>}
    {notice && <div className="ios-insight-notice" role="status">{notice}</div>}
    <div className="ios-insight-composer-card">
      <div className="ios-insight-consent"><div className="ios-insight-consent-row">
        <div><span>同意发送命盘与问题</span><small>可能按模型服务商用量收费</small></div>
        <Switch checked={consent} disabled={loading || !active}
          label="同意发送命盘与问题，可能按量收费" onChange={(checked: boolean) => { setConsent(checked); setError(''); }} />
        </div><p>发送给 {settings?.configured ? settings.model : '你配置的模型'} · 上限 {settings?.maxTokens ?? DEFAULT_MAX_TOKENS} tokens</p>
      </div>
      <details className="ios-insight-privacy"><summary>发送范围与隐私说明<Icon name="arrow-down" size={14} /></summary>
        <p>会发送星曜、年龄、性别、今年及所选年份资料、你的问题和最近已完成对话。不发送姓名、出生地点或原始出生日期时间。模型服务可能按量收费。</p>
        <p>仅供传统文化学习与娱乐，不作医疗或投资预测。切换时间会清空旧解读；离开本页会停止生成，不会自动重试或续写。</p>
      </details>
      {draftLabel && <div className="ios-insight-draft-label"><Icon name="edit" size={14} />{draftLabel} · 待你确认发送</div>}
      <div className="ios-insight-composer"><textarea ref={composer} rows={1} aria-label="解读问题" value={input} maxLength={4000}
        disabled={loading || !active} placeholder="写下你的问题，或直接解读所选主题" enterKeyHint="enter"
        onChange={event => { setInput(event.target.value); setDraftLabel(undefined); }}
        onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) { event.preventDefault(); sendInput(); } }} />
        {loading ? <Button variant="secondary" icon="stop" onClick={() => stop()} aria-label="停止解读">停止</Button>
          : <Button variant="primary" icon="send" onClick={sendInput} disabled={!active || settingsLoading} aria-label="发送解读问题">{input.trim() ? '发送' : '开始解读'}</Button>}
      </div><p className="ios-insight-composer-caption">只在你发送时调用模型 · 不自动续写{input.length > 3500 ? ` · ${input.length}/4000` : ''}</p>
    </div>
  </section>;
}

import { useMemo, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import type { SavedChart } from '@/lib/saved-charts';
import { BottomSheet, Button, EmptyState, Icon, IconButton, InlineMessage } from './ui';
import { haptic } from './preferences';

interface Props {
  records: SavedChart[]; currentId: string | null; disabled?: boolean;
  onOpen: (record: SavedChart) => void; onDelete: (id: string) => boolean;
  onRename: (record: SavedChart, title: string) => boolean; onNew: () => void;
}
export default function IosLibrary({ records, currentId, disabled, onOpen, onDelete, onRename, onNew }: Props) {
  const [search, setSearch] = useState('');
  const [revealed, setRevealed] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ id: string; mode: 'menu' | 'rename' | 'delete' } | null>(null);
  const [title, setTitle] = useState('');
  const [actionError, setActionError] = useState('');
  const reduced = useReducedMotion();
  const selected = records.find(record => record.id === selection?.id);
  const visible = useMemo(() => [...records].sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).filter(record => `${record.title} ${record.birthInfo.name || ''}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [records, search]);
  function action(record: SavedChart, mode: 'menu' | 'rename' | 'delete') { haptic('selection'); setSelection({ id: record.id, mode }); setTitle(record.title); setActionError(''); }
  return <>
    {records.length > 0 && <div className="ios-search ios-library-search"><Icon name="search" size={20}/><input aria-label="搜索本机命盘" placeholder="搜索命盘" value={search} onChange={event => setSearch(event.target.value)}/>{search && <IconButton label="清除搜索" icon="close" onClick={() => setSearch('')}/>}</div>}
    {records.length === 0 ? <EmptyState icon="library" title="你的命盘，都在这里" description="起盘后点一下保存。下次打开，直接从这里继续。" action={<Button icon="plus" onClick={onNew}>新建命盘</Button>}/> : visible.length === 0 ? <EmptyState icon="search" title="没有找到命盘" description="试试其他名字，搜索只在本机进行。"/> : <>
      <p className="ios-library-count">{records.length} 张本机存盘 · 最多 50 张</p>
      <div className="ios-library-list">{visible.map((record, index) => {
        const raw = record.formData;
        const date = raw ? `${raw.year}.${raw.month}.${raw.day}` : `${record.birthInfo.year}.${record.birthInfo.month}.${record.birthInfo.day}`;
        return <article className="ios-library-item" key={record.id}>
          <button type="button" className="ios-library-delete-swipe" tabIndex={revealed === record.id ? 0 : -1} aria-hidden={revealed !== record.id} aria-label={`删除${record.title}`} disabled={disabled} onClick={() => action(record, 'delete')}><div><Icon name="trash" size={22}/><span>删除</span></div></button>
          <motion.div style={{ position:'relative',zIndex:1,touchAction:'pan-y' }} drag={disabled ? false : 'x'} dragConstraints={{ left:-88,right:0 }} dragElastic={.04}
            animate={{ x:revealed === record.id ? -88 : 0 }} transition={reduced ? { duration:0 } : { type:'spring',stiffness:480,damping:40 }}
            onDragEnd={(_event, info) => setRevealed(info.offset.x < -42 || info.velocity.x < -350 ? record.id : null)}>
            <button type="button" className={`ios-library-open ${currentId === record.id ? 'is-current' : ''}`} disabled={disabled} onClick={() => { setRevealed(null); haptic('selection'); onOpen(record); }}>
              <span className="ios-avatar" style={index % 3 === 1 ? { background:'linear-gradient(140deg,#34a6a0,#437bd4)' } : index % 3 === 2 ? { background:'linear-gradient(140deg,#ba7ac6,#6b6ed5)' } : undefined}>{record.title.slice(0,1)}</span>
              <span className="ios-library-main"><span className="ios-library-name">{record.title}{currentId === record.id && <span className="ios-library-current">当前</span>}</span><span className="ios-library-date">{date} · {record.birthInfo.gender === 'male' ? '男命' : '女命'}{raw?.unknownTime ? ' · 时辰不详' : ''}</span></span>
            </button>
            <IconButton label={`${record.title}的更多操作`} icon="more" className="ios-library-more" disabled={disabled} onClick={() => action(record,'menu')}/>
          </motion.div>
        </article>;
      })}</div>
    </>}
    <p className="ios-library-note"><Icon name="shield" size={15} style={{ display:'inline',verticalAlign:'-3px',marginRight:5 }}/>存盘仅保存在本应用，离线可用。卸载或清除应用数据会丢失；不包含 AI 对话和 Key。</p>
    <BottomSheet open={!!selected && !!selection} onClose={() => setSelection(null)} title={selection?.mode === 'rename' ? '重命名命盘' : selection?.mode === 'delete' ? '删除这张存盘？' : selected?.title || '命盘操作'}
      description={selection?.mode === 'delete' ? '删除无法撤销，其他存盘和模型设置不会改变。' : undefined}
      footer={selection?.mode === 'rename' ? <Button disabled={!title.trim() || title.length > 80} onClick={() => { if (selected && onRename(selected,title.trim())) setSelection(null); else setActionError('重命名未成功，原存盘未覆盖。'); }}>保存名称</Button> : selection?.mode === 'delete' ? <><Button variant="secondary" onClick={() => setSelection(null)}>取消</Button><Button variant="danger" onClick={() => { if (selected && onDelete(selected.id)) { setSelection(null); setRevealed(null); } else setActionError('删除未成功，原存盘未改变。'); }}>确认删除</Button></> : undefined}>
      {actionError && <InlineMessage tone="error">{actionError}</InlineMessage>}
      {selection?.mode === 'menu' ? <div className="ios-action-list"><button type="button" onClick={() => { if (selected) { onOpen(selected); setSelection(null); } }}><Icon name="chart"/>打开命盘</button><button type="button" onClick={() => setSelection(previous => previous ? { ...previous,mode:'rename' } : null)}><Icon name="edit"/>重命名</button><button type="button" className="is-danger" onClick={() => setSelection(previous => previous ? { ...previous,mode:'delete' } : null)}><Icon name="trash"/>删除存盘</button></div> : selection?.mode === 'rename' ? <><label className="ios-sheet-label" htmlFor="rename-chart">存盘名称</label><input id="rename-chart" aria-label="新的命盘名称" data-autofocus value={title} onChange={event => setTitle(event.target.value)} maxLength={80} className="ios-sheet-field"/></> : <p style={{ padding:'4px 0 12px',lineHeight:1.7 }}>将从本机命盘库删除「{selected?.title}」。如果当前仍显示这张命盘，画面仅临时保留，刷新后不会再恢复它。</p>}
    </BottomSheet>
  </>;
}

/**
 * dsh-rules-panel —— 客户端半边：设置页左侧多一项「规则开关」。
 *
 * 注册方式照抄本机已验证的两处：
 *   - slot 名与字段：dsh-prompt-inject 的 settings.section（id/order/label/inject）
 *   - 模块加载器格式：dsh-voice-switch 的 window.__ModuleLoader__.load({id, factory})
 *
 * 刻意不 require('@deepseek-ai/dsh-client-ui-primitives')：DSH 自己的开发文档
 * 明确写着客户端插件不该把 Client 包当模块加载，且本机 asar 里也查不到这个包。
 * 所有控件都用原生元素自绘，取不到官方组件也照样能画、能点。
 *
 * 每个组一行：开关 + 名称 + 注入点 + 字数 + 编辑。点编辑展开 textarea，
 * 保存走 POST /rules-panel/save，写回 rules.json（revision 自增）。
 */
window.__ModuleLoader__.load({
	id: 'dsh-rules-panel',
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;

		const ROUTE_STATE = '/rules-panel/state';
		const ROUTE_TOGGLE = '/rules-panel/toggle';
		const ROUTE_SAVE = '/rules-panel/save';
		const SLOT = 'settings.section';

		const React = require('react');
		const h = React.createElement;
		const { useState, useEffect, useCallback } = React;

		const FONT = '-apple-system,"Segoe UI","Microsoft YaHei",sans-serif';
		const MONO = 'ui-monospace,Consolas,"Cascadia Mono",monospace';

		/* ---------- 自绘开关 ---------- */
		const Switch = ({ checked, busy, onToggle }) => {
			const width = 38;
			const knob = 16;
			return h('button', {
				type: 'button',
				role: 'switch',
				'aria-checked': checked ? 'true' : 'false',
				disabled: busy,
				onClick: onToggle,
				style: {
					position: 'relative',
					width: width + 'px',
					height: '22px',
					flex: '0 0 auto',
					padding: '0',
					border: '0',
					borderRadius: '11px',
					cursor: busy ? 'progress' : 'pointer',
					opacity: busy ? 0.6 : 1,
					background: checked ? 'rgba(99,102,241,.95)' : 'rgba(127,127,127,.35)',
					transition: 'background .15s ease',
				},
			}, h('span', {
				style: {
					position: 'absolute',
					top: '3px',
					left: checked ? (width - knob - 3) + 'px' : '3px',
					width: knob + 'px',
					height: knob + 'px',
					borderRadius: '50%',
					background: '#fff',
					boxShadow: '0 1px 3px rgba(0,0,0,.3)',
					transition: 'left .15s ease',
				},
			}));
		};

		/* ---------- 小按钮 ---------- */
		const Btn = ({ children, onClick, disabled, tone }) => h('button', {
			type: 'button',
			onClick,
			disabled,
			style: {
				height: '24px',
				padding: '0 10px',
				border: '1px solid rgba(127,127,127,.35)',
				borderRadius: '6px',
				background: tone === 'primary' ? 'rgba(99,102,241,.9)' : 'transparent',
				color: tone === 'primary' ? '#fff' : 'inherit',
				font: '500 11px/1 ' + FONT,
				cursor: disabled ? 'default' : 'pointer',
				opacity: disabled ? 0.5 : 1,
			},
		}, children);

		/* ---------- 单行（含编辑态） ---------- */
		const Row = ({ group, busy, onToggle, onSave }) => {
			const [editing, setEditing] = useState(false);
			const [draft, setDraft] = useState(group.text || '');
			const [saving, setSaving] = useState(false);
			const [err, setErr] = useState('');

			// 外部数据刷新（保存成功/别处改动）时把草稿同步回来，但别打断正在编辑的人
			useEffect(() => {
				if (!editing) setDraft(group.text || '');
			}, [group.text, editing]);

			const dirty = draft !== (group.text || '');

			const save = useCallback(async () => {
				setSaving(true);
				setErr('');
				try {
					const out = await onSave(group.id, group.point, draft);
					if (out && out.ok === false) setErr(out.error || '保存失败');
					else setEditing(false);
				} catch (e) {
					setErr(String(e && e.message || e));
				}
				setSaving(false);
			}, [draft, group.id, group.point, onSave]);

			const onKeyDown = (event) => {
				if ((event.ctrlKey || event.metaKey) && event.key === 's') {
					event.preventDefault();
					if (dirty && !saving) save();
				}
				if (event.key === 'Escape') {
					setDraft(group.text || '');
					setEditing(false);
				}
			};

			const head = h('div', {
				style: { display: 'flex', alignItems: 'center', gap: '12px', padding: '12px 14px' },
			},
				h(Switch, { checked: group.enabled, busy: busy === group.id, onToggle: () => onToggle(group.id, !group.enabled) }),
				h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
					h('div', { style: { font: '500 13px/1.4 ' + FONT } }, group.name),
					h('div', { style: { font: '400 11px/1.5 ' + FONT, opacity: .55, marginTop: '2px', wordBreak: 'break-all' } },
						(group.points.join(' · ') || '（未设置注入点）') + (group.multiPoint ? '（多注入点，此处只编辑第一个）' : ''),
					),
				),
				h('div', { style: { font: '400 11px/1 ' + FONT, opacity: .55, flex: '0 0 auto' } },
					group.enabled ? group.chars + ' 字符' : '已关闭',
				),
				h(Btn, {
					onClick: () => {
						if (editing) { setDraft(group.text || ''); setEditing(false); }
						else setEditing(true);
					},
				}, editing ? '取消' : '编辑'),
			);

			if (!editing) {
				return h('div', {
					style: {
						borderRadius: '10px',
						border: '1px solid rgba(127,127,127,.22)',
						marginBottom: '8px',
						opacity: group.enabled ? 1 : 0.55,
					},
				}, head);
			}

			const body = h('div', { style: { padding: '0 14px 12px' } },
				h('textarea', {
					value: draft,
					onChange: (e) => setDraft(e.target.value),
					onKeyDown,
					spellCheck: false,
					style: {
						width: '100%',
						boxSizing: 'border-box',
						minHeight: '220px',
						padding: '10px 12px',
						borderRadius: '8px',
						border: '1px solid rgba(127,127,127,.3)',
						background: 'rgba(0,0,0,.18)',
						color: 'inherit',
						font: '400 12px/1.7 ' + MONO,
						resize: 'vertical',
						outline: 'none',
					},
				}),
				h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginTop: '8px', flexWrap: 'wrap' } },
					h(Btn, { onClick: save, disabled: !dirty || saving, tone: 'primary' }, saving ? '保存中…' : '保存（Ctrl+S）'),
					h(Btn, { onClick: () => { setDraft(group.text || ''); setEditing(false); }, disabled: saving }, '放弃'),
					h('span', { style: { font: '400 11px/1 ' + FONT, opacity: .5 } },
						draft.length + ' 字符' + (dirty ? ' · 未保存' : ''),
					),
				),
				err ? h('div', { style: { font: '400 11px/1.6 ' + FONT, color: '#f87171', marginTop: '6px' } }, err) : null,
			);

			return h('div', {
				style: {
					borderRadius: '10px',
					border: '1px solid rgba(99,102,241,.5)',
					marginBottom: '8px',
					background: 'rgba(99,102,241,.06)',
				},
			}, head, body);
		};

		/* ---------- 设置页 ---------- */
		const RulesPanel = () => {
			const [state, setState] = useState(null);
			const [error, setError] = useState('');
			const [busy, setBusy] = useState('');

			const load = useCallback(async () => {
				try {
					const res = await fetch(ROUTE_STATE, { credentials: 'same-origin' });
					const json = await res.json();
					if (json && json.error) setError('读配置出错：' + json.error);
					else setError('');
					setState(json);
				} catch (err) {
					setError('读状态失败：' + String(err && err.message || err));
				}
			}, []);

			useEffect(() => { load(); }, [load]);

			const toggle = useCallback(async (id, enabled) => {
				setBusy(id);
				try {
					const res = await fetch(ROUTE_TOGGLE, {
						method: 'POST',
						credentials: 'same-origin',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ id, enabled }),
					});
					const json = await res.json();
					if (json && json.ok) { setState(json); setError(''); }
					else setError((json && json.error) || '切换失败');
				} catch (err) {
					setError('切换失败：' + String(err && err.message || err));
				}
				setBusy('');
			}, []);

			const save = useCallback(async (id, point, text) => {
				const res = await fetch(ROUTE_SAVE, {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ id, point, text }),
				});
				const json = await res.json();
				if (json && json.ok) { setState(json); setError(''); }
				return json;
			}, []);

			const wrap = (children) => h('div', { style: { padding: '4px 2px 8px' } }, children);

			if (!state) return wrap(h('div', { style: { font: '400 12px/1.6 ' + FONT, opacity: .6 } }, error || '加载中…'));

			const onCount = state.groups.filter((g) => g.enabled).length;

			return wrap([
				h('div', { key: 'head', style: { marginBottom: '14px' } },
					h('div', { style: { font: '600 14px/1.4 ' + FONT, marginBottom: '4px' } }, '规则开关'),
					h('div', { style: { font: '400 11px/1.6 ' + FONT, opacity: .55 } },
						'开 ' + onCount + ' / 共 ' + state.groups.length + ' 条 · 合计 ' + state.totalChars +
						' 字符（约 ' + state.tokenEstimate + ' token/轮）· revision ' + state.revision,
					),
				),
				...(state.groups.length
					? state.groups.map((g) => h(Row, { key: g.id, group: g, busy, onToggle: toggle, onSave: save }))
					: [h('div', { key: 'empty', style: { font: '400 12px/1.6 ' + FONT, opacity: .55 } }, '还没有任何规则组。')]),
				error ? h('div', { key: 'err', style: { font: '400 11px/1.6 ' + FONT, color: '#f87171', marginTop: '8px' } }, error) : null,
				h('div', { key: 'foot', style: { font: '400 10px/1.6 ' + FONT, opacity: .4, marginTop: '12px', wordBreak: 'break-all' } },
					'改完下一轮 system prompt 生效，不用重启。真源：' + state.file,
				),
			]);
		};

		const inject = ['slots'];

		const apply = (ctx) => {
			try {
				ctx.slots.inject(SLOT, () => ctx.slots.register({
					name: SLOT,
					id: 'rulesPanel',
					order: 51,            // 紧挨 dsh-prompt-inject（order 50）之后
					label: () => '规则开关',
					inject: () => ({}),
				}, RulesPanel));
			} catch (err) {
				// 注册失败也不影响壳
			}
		};

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});

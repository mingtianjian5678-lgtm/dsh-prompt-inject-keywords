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

		/* ---------- 关键词匹配（必须与 groupResolver.js 的 keywordMatches 同语义） ---------- */
		// 试句框一旦和真实注入器口径不同，就会在「会不会注入」上给出错误答案。
		// 浏览器端 / 第三方包 / PowerShell 三处跨语言没法共享代码，
		// 靠 tests/matcher-parity.test.mjs 保证结果一致。
		const normalizeForMatch = (value) => String(value ?? '').normalize('NFKC').toLowerCase();
		const keywordMatches = (haystack, keyword) => {
			const needle = normalizeForMatch(keyword);
			if (!needle) return false;
			// 纯 ASCII 词要求词边界：install 不该命中 reinstall / uninstall / installer
			if (/^[a-z0-9][a-z0-9 _-]*$/.test(needle)) {
				const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
				return new RegExp('(^|[^a-z0-9])' + escaped + '([^a-z0-9]|$)').test(haystack);
			}
			return haystack.includes(needle);
		};
		/* ---------- 关键词编辑器 + 试句框 ---------- */
		// 这一块解决的是「核心功能是关键词，但只能手改 JSON」的问题。
		const KeywordEditor = ({ group, onSaveKeywords }) => {
			const [draft, setDraft] = useState('');
			const [probe, setProbe] = useState('');
			const [busyKw, setBusyKw] = useState(false);
			const [msg, setMsg] = useState('');
			const kws = Array.isArray(group.keywords) ? group.keywords : [];

			const commit = useCallback(async (next) => {
				setBusyKw(true);
				setMsg('');
				try {
					const out = await onSaveKeywords(group.id, next);
					if (out && out.ok === false) setMsg(out.error || '保存失败');
				} catch (error) {
					setMsg(String(error && error.message || error));
				}
				setBusyKw(false);
			}, [group.id, onSaveKeywords]);

			const add = () => {
				const v = draft.trim();
				if (!v) return;
				if (kws.includes(v)) { setDraft(''); return; }
				commit([...kws, v]);
				setDraft('');
			};
			const remove = (kw) => commit(kws.filter((k) => k !== kw));

			// 风险提示：单字、极短英文最容易误命中
			const riskOf = (kw) => {
				if (kw.length === 1) return '单字，容易误命中';
				if (/^[a-z]{1,3}$/i.test(kw)) return '1-3 个字母的英文词，单独成词的机会太少，容易漏触或误触';
				return '';
			};

			const probeText = probe.trim();
			const probeHaystack = normalizeForMatch(probeText);
			const hits = probeText
				? kws.filter((kw) => keywordMatches(probeHaystack, kw))
				: null;

			const chip = (kw) => h('span', {
				key: kw,
				style: {
					display: 'inline-flex', alignItems: 'center', gap: '6px',
					padding: '2px 4px 2px 8px', borderRadius: '6px',
					background: 'rgba(99,102,241,.18)', border: '1px solid rgba(99,102,241,.35)',
					font: '400 11px/1.7 ' + MONO,
				},
			},
				h('span', { style: { color: riskOf(kw) ? '#fbbf24' : 'inherit' } }, kw),
				h('span', {
					title: riskOf(kw) || '移除',
					style: { cursor: busyKw ? 'default' : 'pointer', opacity: busyKw ? .4 : .65, padding: '0 3px', fontSize: '12px' },
					onClick: () => { if (!busyKw) remove(kw); },
				}, '×'),
			);

			const rowStyle = { font: '400 11px/1.6 ' + FONT };

			return h('div', { style: { padding: '0 14px 12px' } },
				h('div', { style: { ...rowStyle, opacity: .55, marginBottom: '6px' } },
					kws.length ? '关键词（命中任一才注入；空 = 无条件每轮都注入）' : '关键词：没配 = 无条件每轮都注入',
				),
				h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' } },
					...kws.map(chip),
					h('input', {
						value: draft,
						placeholder: '加一个词，回车',
						disabled: busyKw,
						onInput: (event) => setDraft(event.target.value),
						onKeyDown: (event) => {
							if (event.key === 'Enter') { event.preventDefault(); add(); }
						},
						style: {
							width: '130px', padding: '3px 8px', borderRadius: '6px',
							border: '1px dashed rgba(127,127,127,.45)', background: 'transparent',
							color: 'inherit', font: '400 11px/1.7 ' + MONO, outline: 'none',
						},
					}),
				),
				h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px', flexWrap: 'wrap' } },
					h('input', {
						value: probe,
						placeholder: '试一句：这句话会不会命中？',
						onInput: (event) => setProbe(event.target.value),
						style: {
							flex: '1 1 220px', padding: '4px 8px', borderRadius: '6px',
							border: '1px solid rgba(127,127,127,.3)', background: 'rgba(0,0,0,.15)',
							color: 'inherit', font: '400 11px/1.7 ' + FONT, outline: 'none',
						},
					}),
					probeText
						? h('span', { style: { ...rowStyle, color: hits.length ? '#34d399' : '#94a3b8' } },
							hits.length ? '命中：' + hits.join(' / ') : '不命中（这句话不会注入本组）')
						: null,
				),
				group.systemPoints && group.systemPoints.length
					? h('div', { style: { ...rowStyle, color: '#fbbf24', marginTop: '8px' } },
						'注意：正文同时放在 ' + group.systemPoints.join(' / ') + ' 上。关键词只对 user.prefix / user.suffix 生效，那部分是【无条件】每轮注入的。')
					: null,
				msg ? h('div', { style: { ...rowStyle, color: '#f87171', marginTop: '6px' } }, msg) : null,
			);
		};

		/* ---------- 单行（含编辑态） ---------- */
		const Row = ({ group, busy, onToggle, onSave, onSaveKeywords }) => {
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
			}, head, h(KeywordEditor, { group, onSaveKeywords }), body);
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

			// 词表走同一个 /save，只是不带 text —— 服务端按「至少给一个」校验
			const saveKeywords = useCallback(async (id, keywords) => {
				const res = await fetch(ROUTE_SAVE, {
					method: 'POST',
					credentials: 'same-origin',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ id, keywords }),
				});
				const json = await res.json();
				if (json && json.ok) { setState(json); setError(''); }
				return json;
			}, []);

			const wrap = (children) => h('div', { style: { padding: '4px 2px 8px' } }, children);

			if (!state) return wrap(h('div', { style: { font: '400 12px/1.6 ' + FONT, opacity: .6 } }, error || '加载中…'));

			const onCount = state.groups.filter((g) => g.enabled).length;
			const always = Number(state.alwaysChars) || 0;
			const cond = Number(state.conditionalChars) || 0;
			const tokAlways = Number(state.tokenEstimate) || 0;
			const tokMax = Number(state.tokenMax) || 0;

			return wrap([
				h('div', { key: 'head', style: { marginBottom: '14px' } },
					h('div', { style: { font: '600 14px/1.4 ' + FONT, marginBottom: '4px' } }, '规则开关'),
					h('div', { style: { font: '400 11px/1.6 ' + FONT, opacity: .55 } },
						'开 ' + onCount + ' / 共 ' + state.groups.length + ' 条 · revision ' + state.revision,
					),
					// 三段口径：常驻每轮都算，条件组只在命中时才追加
					h('div', { style: { font: '400 11px/1.6 ' + FONT, opacity: .75, marginTop: '6px' } },
						h('span', { style: { color: '#60a5fa' } }, '常驻 ' + always + ' 字符（约 ' + tokAlways + ' token/轮）'),
						cond > 0
							? h('span', {}, ' · ' + h('span', { style: { color: '#34d399' } }, '命中时追加 ' + cond + ' 字符') +
								' · 最大 ' + (always + cond) + ' 字符（约 ' + tokMax + ' token）')
							: null,
					),
				),
				...(state.groups.length
					? state.groups.map((g) => h(Row, { key: g.id, group: g, busy, onToggle: toggle, onSave: save, onSaveKeywords: saveKeywords }))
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

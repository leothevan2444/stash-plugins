(function (w) {
  'use strict';
  if (!w) return;
  const { api, React, h, useText, useRead, useAction, rpc, message, button, dialog, notify } = w;
  const labels = {
    pending: '等待处理', preparing: '准备中', uploading: '上传中', queued: '排队中', running: '运行中', retrying: '重试中',
    canceling: '取消中', canceled: '已取消', succeeded: '已完成', failed: '失败', synced: '就绪', scanning: '等待识别',
    conflict: '已有同语言字幕', error: '同步失败', written: '已写入非主文件', partial: '不完整',
    generate: '生成字幕', both: '生成并翻译', translate: '翻译字幕', waiting_translation: '等待翻译', translating: '翻译中',
    original: '原文', translation: '译文', completed: '已完成', transcribing: '转写中',
  };
  const names = { both: 'Generate and translate', generate: 'Generate subtitles', translate: 'Translate subtitles', synced: 'Ready', written: 'Saved to secondary file', conflict: 'Existing subtitle', scanning: 'Indexing' };
  const label = (s, t) => t(names[s] || s, labels[s] || s);
  function status(j, t) {
    const text = j.Cancel && j.Active ? 'canceling' : j.Status;
    return label(text,t) + (j.Percent != null && j.Status === 'running' ? ' ' + Math.round(j.Percent) + '%' : '');
  }
  function useJobs(scene) {
    const [page, setPage] = React.useState(1);
    const [list, error] = useRead('jobs', { Scene: scene, Page: page }, true);
    React.useEffect(() => {
      if (list && page > 1 && !list.Items.length) setPage(Math.max(1,Math.ceil(list.Total/20)));
    },[list]);
    return { list, page, setPage, error, scene };
  }
  function ManagerTasks() {
    return h(Tasks, useJobs());
  }
  function Tasks({ scene, page, setPage, list, error }) {
    const t = useText(), action = useAction();
    const [selected, select] = React.useState('');
    const rows = list?.Items || [], job = rows.find(j => j.ID === selected);
    const pages = Math.max(1, Math.ceil((list?.Total || 0)/20));
    function invoke(op, payload, question) {
      if (question && !window.confirm(question)) return;
      void action.run(async () => {
        await rpc(op, { ...payload, Confirm: !!question });
        notify();
      });
    }
    const note = error && h('div', { className: 'text-danger' }, message(error,t));
    const sync = j => (j.Artifacts || []).map(x => x.Language + ' · ' + label(x.State,t)).join(', ') || '—';
    const link = (j, compact = false) => h(api.libraries.ReactRouterDOM.Link, { to: '/scenes/' + j.Scene, title: j.Scene + ' · ' + j.Label }, compact ? (j.Code || j.Scene) : (j.Label || '#' + j.Scene));
    const details = job && dialog(t('Subtitle task','字幕任务'), h(React.Fragment, null,
      link(job), h('div', null, job.ID), h('p', null, status(job,t), ' · ', label(job.Stage,t)),
      h('div', null, t('Remote task', '远端任务'), ' ', job.RemoteID || '—', ' · ', t('Attempt', '执行次数'), ' ', job.Attempt),
      h('div', null, t('File ID', '文件 ID'), ' ', job.File, ' · ', job.Source.Name || t('Audio stream', '音轨') + ' ' + job.Track),
      h('p', null, Object.values(job.Options).filter(x => typeof x === 'string' && x).join(' · ')),
      job.Warnings > 0 && h('p', { className: 'text-warning' }, job.Warnings + t(' Headless warnings', ' 条 Headless 警告')),
      (job.Problem || job.RemoteError) && h('p', { className: 'text-danger' }, message(job.Problem || job.RemoteError,t)),
      job.Artifacts.map(x => h('div', { className: 'wj-actions', key: x.ID },
        h('strong', null, label(x.Role,t), ' · ', x.Language, '.', x.Format), label(x.State,t),
        x.Problem && message(x.Problem,t),
        !job.Cancel && ['error','conflict'].includes(x.State) && button(t('Sync again','重新同步'), () => invoke('resync',{ ID: job.ID, Source: x.ID }), action.busy),
        x.State === 'conflict' && x.Replaceable && button(t('Replace','替换'), () => invoke('replace',{ ID: job.ID, Source: x.ID, Hash: x.Existing },t('Back up and replace the existing subtitle?', '备份并替换现有字幕？')),action.busy))),
      note, action.alert),
      h(React.Fragment, null,
        job.Active && button(t('Cancel task','取消任务'), () => invoke('cancel',{ ID: job.ID }), action.busy || job.Cancel),
        !job.Active && (job.Status === 'failed' || job.Problem && job.Problem !== 'empty') && button(job.TranslationRetry ? t('Retry translation','重试翻译') : t('Retry','重试'), () => invoke('retry',{ ID: job.ID }),action.busy),
        button(t('Close','关闭'), () => select(''))), () => select(''));
    return h('div', { className: 'wj-tasks' },
      !job && note, !job && action.alert,
      scene && list && !rows.length && h('p', { className: 'text-muted' }, t('No subtitle tasks','暂无字幕任务')),
      !scene && !list && !error ? h(w.Loading) : scene ? rows.map(j => h('div', { key: j.ID, className: 'wj-job' },
        h('button', { type: 'button', className: 'btn btn-link p-0', title: j.ID, onClick: () => select(j.ID) }, label(j.Mode,t)),
        h('span', null, status(j,t), j.Problem && ' ⚠'),
        h('small', { className: 'text-muted' }, new Date(j.Created*1000).toLocaleString()),
        j.Artifacts.length > 0 && h('small', null, sync(j)))) :
      rows.length ? h('div', { className: 'table-responsive' }, h('table', { className: 'table table-sm table-hover' },
        h('thead', null, h('tr',null,[t('Task ID','任务 ID'),t('Scene','影片'),t('Action','操作'),t('Status','执行状态'),t('Subtitles','字幕同步'),t('Created','创建时间')].map(x => h('th',{key:x},x)))),
        h('tbody', null, rows.map(j => h('tr',{ key:j.ID },
          h('td',null,h('button',{ type:'button', className:'btn btn-link btn-sm p-0', title:j.ID, onClick:()=>select(j.ID) },j.ID.slice(0,8))),
          h('td',null,link(j,true)),h('td',null,label(j.Mode,t)),h('td',null,status(j,t),j.Problem && ' ⚠'),h('td',null,sync(j)),h('td',null,new Date(j.Created*1000).toLocaleString())))))) : h('p',{className:'text-muted'},t('No subtitle tasks','暂无字幕任务')),
      (!scene || pages > 1) && h('nav',{className:'content wj-pagination','aria-label':t('Task pages','任务分页')},
        h('span',{className:'text-muted small','aria-live':'polite'},
          t('Page '+page+' · '+(list?.Total ?? 0)+' entries','第 '+page+' 页 · 共 '+(list?.Total ?? 0)+' 项')),
        h('div',{className:'wj-actions my-0'},
          button(t('Previous page','上一页'),()=>setPage(page-1),page<=1 || action.busy),
          button(t('Next page','下一页'),()=>setPage(page+1),page>=pages || action.busy))), details);
  }
  Object.assign(w,{ Tasks, ManagerTasks, useJobs, label });
})(globalThis.WhisperJAVCompanion);

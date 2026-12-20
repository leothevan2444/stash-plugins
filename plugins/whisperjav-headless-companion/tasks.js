(function (w) {
  'use strict';
  if (!w) return;
  const { api, React, h, useText, useRead, useAction, rpc, message, button, dialog, notify } = w;
  const labels = {
    partial_failure:'部分失败', waiting: '等待', active:'处理中', ready:'就绪', paused:'已暂停', skipped:'已跳过', complete:'补全字幕',
    pending: '等待处理', preparing: '准备中', uploading: '上传中', queued: '排队中', running: '运行中', retrying: '重试中',
    canceling: '取消中', canceled: '已取消', succeeded: '已完成', failed: '失败', synced: '就绪', scanning: '等待识别',
    conflict: '已有同语言字幕', error: '同步失败', written: '已写入非主文件', partial: '不完整',
    generate: '生成字幕', both: '生成并翻译', translate: '翻译字幕', waiting_translation: '等待翻译', translating: '翻译中',
    starting:'引擎启动', extracting:'远端音频处理', scene_detection:'场景检测', loading_model:'加载模型',
    postprocessing:'后处理', validating:'校验', finalizing:'远端收尾',
    original: '原文', translation: '译文', completed: '已完成', transcribing: '转写中',
  };
  const names = { partial_failure:'Partially failed', complete:'Complete missing subtitles', active:'Processing', ready:'Ready', paused:'Paused', waiting:'Waiting', skipped:'Skipped', both: 'Generate and translate', generate: 'Generate subtitles', translate: 'Translate subtitles', synced: 'Ready', written: 'Saved to secondary file', conflict: 'Existing subtitle', scanning: 'Indexing' };
  const label = (s, t) => t(names[s] || s, labels[s] || s);
  function elapsed(seconds, t) {
    if (seconds > 0 && seconds < 0.1) return t('<0.1 s','不足 0.1 秒');
    if (seconds < 59.95) return +seconds.toFixed(1) + t(' s',' 秒');
    const n = Math.round(seconds);
    const hours = Math.floor(n / 3600), minutes = Math.floor(n / 60) % 60;
    return (hours ? hours + t(' h ',' 小时 ') : '') +
      (minutes ? minutes + t(' min ',' 分 ') : '') + n % 60 + t(' s',' 秒');
  }
  function timings(j, t, compact = false) {
    const remote = j.RemoteSeconds || {};
    const stages = [
      [t('Local wait','本地等待'), j.WaitSeconds],
      [t('Audio extraction','提取音频'), j.ExtractSeconds],
      [t('Upload','上传'), j.UploadSeconds],
      [t('Headless queue','远端排队'), remote.queued],
      [t('Preparation','远端准备'), remote.preparing],
      [t('Startup','引擎启动'), remote.starting],
      [t('Remote audio processing','远端音频处理'), remote.extracting],
      [t('Scene detection','场景检测'), remote.scene_detection],
      [t('Model loading','加载模型'), remote.loading_model],
      [t('Transcription','语音识别'), remote.transcribing],
      [t('Post-processing','后处理'), remote.postprocessing],
      [t('Validation','校验'), remote.validating],
      [t('Translation queue','等待翻译'), remote.waiting_translation],
      [t('Translation','字幕翻译'), remote.translating],
      [t('Finalization','远端收尾'), remote.finalizing],
      [t('Subtitle sync','字幕同步'), j.SyncSeconds],
    ].filter(([,seconds]) => Number.isFinite(seconds) && seconds >= 0);
    if (!stages.length) return null;
    const title = t('Stage timings','分阶段耗时');
    const rows = h('dl',{className:'mb-2 mt-1'},stages.map(([name,seconds]) =>
      h('div',{key:name,className:'d-flex justify-content-between'},
        h('dt',{className:'font-weight-normal mr-3'}, name),
        h('dd',{className:'mb-0 text-nowrap'},elapsed(seconds,t)))));
    return compact ? h('details',null,h('summary',null,title),rows)
      : h('section',{'aria-label':title},h('strong',null,title),rows);
  }
  function status(j, t) {
    if (j.Active && !j.Cancel && j.Status === 'preparing' && j.Mode !== 'translate') {
      if (j.ExtractPercent === 100) return t('Waiting to upload','等待上传');
      return [t('Extracting audio','正在提取音频'),
        j.ExtractPercent != null && j.ExtractPercent + '%',
        j.ExtractSeconds != null && t('Elapsed ','已用时 ') + elapsed(j.ExtractSeconds,t)
      ].filter(Boolean).join(' · ');
    }
    if (j.Problem === 'remote_missing') return t('Remote task unavailable','远端任务不可用');
    if (j.Held && !j.Cancel && j.Active && j.Status === 'queued') return label('paused',t);
    let text = j.Cancel && j.Active ? 'canceling' : j.Status;
    if (j.Batch && !j.Active && !['skipped','canceled'].includes(j.Status)) {
      text = j.Cancel ? 'canceled' : j.Status==='succeeded' && !j.Problem && j.Artifacts?.length &&
        j.Artifacts.every(x=>['synced','written'].includes(x.State)) ? 'ready' : 'failed';
    }
    return label(text,t) + (j.Percent != null && j.Status === 'running' ? ' ' + Math.round(j.Percent) + '%' : '');
  }
  function useJobs(scene) {
    const [page, setPage] = React.useState(1);
    const [detail,setDetail] = React.useState(false);
    const [list, error] = useRead('jobs', { Scene: scene, Page: page }, detail ? 2000 : 4000);
    React.useEffect(() => {
      if (list && page > 1 && !list.Items.length) setPage(Math.max(1,Math.ceil(list.Total/20)));
    },[list]);
    return { list, page, setPage, error, scene, setDetail };
  }
  function ManagerTasks() {
    return h(Tasks, useJobs());
  }
  function Tasks({ scene, page, setPage, list, error, setDetail }) {
    const t = useText(), action = useAction();
    const [selected, select] = React.useState('');
    const rows = list?.Items || [], job = rows.find(j => j.ID === selected);
    React.useEffect(() => {
      setDetail(!!selected && !selected.startsWith('batch:') && !job?.Group);
      return () => setDetail(false);
    }, [selected,job?.Group,setDetail]);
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
    const details = selected.startsWith('batch:') ? h(w.BatchDetails,{id:selected.slice(6),close:()=>select('')}) : job?.Group ? h(w.BatchDetails,{ id:job.ID,close:()=>select('') }) : job && dialog(t('Subtitle task','字幕任务'), h(React.Fragment, null,
      link(job), h('div', null, job.ID), h('p', null, status(job,t), job.Stage && ' · ' + label(job.Stage,t)),
      h('div', null, t('Remote task', '远端任务'), ' ', job.RemoteID || '—', ' · ', t('Attempt', '执行次数'), ' ', job.Attempt),
      h('div', null, t('File ID', '文件 ID'), ' ', job.File, ' · ', job.Source.Name || t('Audio stream', '音轨') + ' ' + job.Track),
      h('p', null, Object.values(job.Options).filter(x => typeof x === 'string' && x).join(' · ')),
      timings(job,t),
      job.Warnings > 0 && h('p', { className: 'text-warning' }, job.Warnings + t(' Headless warnings', ' 条 Headless 警告')),
      (job.Problem || job.RemoteError) && h('p', { className: 'text-danger' }, message(job.Problem || job.RemoteError,t)),
      job.Artifacts.map(x => h('div', { className: 'wj-actions', key: x.ID },
        h('strong', null, label(x.Role,t), ' · ', x.Language, '.', x.Format), label(x.State,t),
        x.Problem && message(x.Problem,t),
        !job.Cancel && ['error','conflict'].includes(x.State) && button(t('Sync again','重新同步'), () => invoke('resync',{ ID: job.ID, Source: x.ID }), action.busy),
        x.State === 'conflict' && x.Replaceable && button(t('Replace','替换'), () => invoke('replace',{ ID: job.ID, Source: x.ID, Hash: x.Existing },t('Back up and replace the existing subtitle?', '备份并替换现有字幕？')),action.busy))),
      note, action.alert),
      h(React.Fragment, null,
        job.Batch && button(t('View batch','查看批次'),()=>select('batch:'+job.Batch)),
        job.Active && button(t('Cancel task','取消任务'), () => invoke('cancel',{ ID: job.ID }), action.busy || job.Cancel),
        !job.Batch && !job.Active && (job.Status === 'failed' || job.Problem && job.Problem !== 'empty') && button(job.TranslationRetry ? t('Retry translation','重试翻译') : t('Retry','重试'), () => invoke('retry',{ ID: job.ID }),action.busy),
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
          h('td',null,j.Group ? t('Batch','批量任务') : link(j,true)),h('td',null,label(j.Mode,t)),h('td',null,status(j,t),j.Problem && ' ⚠'),h('td',null,j.Group ? j.Done+' / '+j.Total : sync(j)),h('td',null,new Date(j.Created*1000).toLocaleString())))))) : h('p',{className:'text-muted'},t('No subtitle tasks','暂无字幕任务')),
      (!scene || pages > 1) && h('nav',{className:'content wj-pagination','aria-label':t('Task pages','任务分页')},
        h('span',{className:'text-muted small','aria-live':'polite'},
          t('Page '+page+' · '+(list?.Total ?? 0)+' entries','第 '+page+' 页 · 共 '+(list?.Total ?? 0)+' 项')),
        h('div',{className:'wj-actions my-0'},
          !scene && h(w.LibraryAction),
          button(t('Previous page','上一页'),()=>setPage(page-1),page<=1 || action.busy),
          button(t('Next page','下一页'),()=>setPage(page+1),page>=pages || action.busy))), details);
  }
  Object.assign(w,{ Tasks, ManagerTasks, useJobs, label, status, timings });
})(globalThis.WhisperJAVCompanion);

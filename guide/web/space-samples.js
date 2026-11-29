// Shared by the phone app, the setup guide and the downloadable Space examples.
const mapPng = 'iVBORw0KGgoAAAANSUhEUgAAAPAAAABgAQAAAAALSMJ8AAAA8klEQVR4nO2V2w2CQBBF704M8W+pwFgCHUgpFmIiBViEpWAHloBWAH/qh2PWTXzwuBCCxhjOBxP25DKzGwjASB8Wqqq5L5kvVwB+VXh2gsIAiHxZ+hIA2MVutSUto/4vPWkSCwWKsG/aDDCafEjbhOpoSXUcsn0jOdNjKTb04XnKtGTHXz3U63xG02HMtNoVTScnqtOc6v2Wbyz52jdmFcBhey8qHdNA9Li8Yzv1tq5b4d7aGgQ9sR3SMpiech1wbVp6p3QOm7/d4YW1VsCzn3H/5BKG7lsrozViMjdMyjUqSLlbs75wfeK6BqlbfDLqn+MG2ulO+acrocUAAAAASUVORK5CYII=';

export function spaceSamples(t) {
  const agenda = t('今日の予定', 'Today’s schedule');
  const events = t('• 10:00 打ち合わせ\n• 14:00 図書館', '• 10:00 Meeting\n• 14:00 Library');
  const tasks = t('残りタスク', 'Remaining tasks');
  const note = t('メモ', 'Note');
  const dashboard = t('今日のダッシュボード', 'Daily dashboard');
  const focus = t('集中タイマー', 'Focus timer');
  const map = t('待ち合わせ場所', 'Meeting point');
  return [
    {id:'dashboard', title:dashboard, purpose:t('次の予定、残りのタスク数、今日のメモをひと目で確認する。', 'Show the next event, remaining task count and a short note for today at a glance.'),
      formats:['cards','list','status','text'], space:{id:'dashboard',title:dashboard,layout:'cards',items:[
        {id:'agenda',title:agenda,text:events}, {id:'remaining',title:tasks,text:'3'},
        {id:'note',title:note,text:t('ノートを持っていく。', 'Bring a notebook.')},
      ]}},
    {id:'schedule', title:agenda, purpose:t('今日と明日の予定を一覧にし、ボタンで要約する。', 'List today’s and tomorrow’s events, with a button to summarize them.'),
      formats:['list'], space:{id:'schedule',title:agenda,layout:'list',items:[
        {id:'day',title:t('日付', 'Day'),text:'',control:{type:'choice',value:'today',options:[
          {id:'today',title:t('今日', 'Today')},{id:'tomorrow',title:t('明日', 'Tomorrow')}]}},
        {id:'agenda',title:agenda,text:events}, {id:'summary',title:t('予定の要約', 'Schedule summary'),text:'',control:{type:'button',label:t('要約する', 'Summarize')}},
      ]}},
    {id:'focus', title:focus, purpose:t('集中時間を5〜60分で選び、開始と残り時間を表示する。', 'Choose 5–60 minutes, start a focus session and show the time remaining.'),
      formats:['status'], space:{id:'focus',title:focus,layout:'list',items:[
        {id:'duration',title:t('集中時間', 'Focus time'),text:'',control:{type:'slider',min:5,max:60,step:5,value:25,unit:t('分', 'min')}},
        {id:'start',title:focus,text:'',control:{type:'button',label:t('開始', 'Start')}},
        {id:'remaining',title:t('残り時間', 'Time remaining'),text:'25 '+t('分','min')},
      ]}},
    {id:'map', title:map, purpose:t('待ち合わせ場所を略図と短い道案内で共有する。', 'Show a meeting point with a simple map and a short direction.'),
      formats:['image','text'], space:{id:'map',title:map,layout:'cards',items:[
        {id:'entrance',title:t('入口', 'Entrance'),text:t('入口から右へ。突き当たりの丸印が集合場所です。', 'Turn right at the entrance. Meet at the circle at the end of the path.'),
          image:{mime:'image/png',name:'meeting-point.png',data_base64:mapPng}},
      ]}},
  ];
}

export function sampleControls(sample) {
  return sample.space.items.flatMap(item => item.control ? [item.control.type] : []);
}

// The preview is illustrative. Only the separate reuse action edits a request.
export function samplePreview(sample, t) {
  const node = (tag, text, className) => {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  const preview = node('div', '', 'space-sample-preview');
  for (const item of sample.space.items) {
    const row = node('div', '', 'space-sample-row');
    row.append(node('strong', item.title));
    if (item.image) {
      const img = node('img');
      img.src = 'data:image/png;base64,' + item.image.data_base64;
      img.alt = item.text;
      row.append(img);
    }
    if (item.text) row.append(node('span', item.text));
    const control = item.control;
    if (control?.type === 'choice') row.append(node('span', t('選択肢', 'Choice') + ' · ' + control.options.map(option => option.title).join(' / ')));
    if (control?.type === 'slider') {
      const meter = node('meter');
      meter.min = control.min; meter.max = control.max; meter.value = control.value;
      meter.setAttribute('aria-label', item.title);
      row.append(node('span', t('スライダー', 'Slider') + ' · ' + control.value + ' ' + control.unit + ' (' + control.min + '–' + control.max + ')'), meter);
    }
    if (control?.type === 'button') row.append(node('span', t('ボタン', 'Button') + ' · ' + control.label));
    preview.append(row);
  }
  return preview;
}

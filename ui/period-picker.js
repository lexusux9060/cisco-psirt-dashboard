import {calendarWeek,dayMs,isoStart,localKey,weekStart} from './summary.mjs';

const byId=id=>document.getElementById(id);
const monthLabel=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'long'});
const dateLabel=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'full'});
const monthOf=day=>isoStart(localKey(day).slice(0,7)+'-01');
function shiftMonth(day,delta){
  const [year,month]=localKey(day).split('-').map(Number);
  const date=new Date(Date.UTC(year,month-1+delta,1));
  return isoStart(date.toISOString().slice(0,10));
}

export function initPeriodPicker(getContext, apply){
  const dialog=byId('period-dialog'),open=byId('period-open'),grid=byId('period-days');
  const previous=byId('period-prev'),next=byId('period-next'),jump=byId('period-jump');
  let min,max,month,cursor,start,end,awaitingEnd,archives;
  const clamp=(value,lower=min,upper=max)=>Math.min(upper,Math.max(lower,value));
  const currentRange=()=>({start:localKey(start),end:localKey(end)});
  const focusDay=()=>grid.querySelector('[tabindex="0"]')?.focus({preventScroll:true});

  function render(focus=false){
    const monthText=monthLabel.format(month);
    if(byId('period-month').textContent!==monthText)byId('period-month').textContent=monthText;
    jump.value=localKey(month).slice(0,7);
    previous.disabled=month<=monthOf(min);
    next.disabled=month>=monthOf(max);
    const stop=shiftMonth(month,1), first=weekStart(month);
    const rows=[];
    for(let week=first;week<stop;week+=7*dayMs){
      const row=document.createElement('tr');
      for(let i=0;i<7;i++){
        const day=week+i*dayMs,cell=document.createElement('td');
        row.append(cell);
        if(day<month||day>=stop)continue;
        const key=localKey(day), archived=archives.has(key);
        const button=document.createElement('button');
        button.type='button';
        button.dataset.day=key;
        button.textContent=Number(key.slice(-2));
        button.disabled=day<min||day>max;
        button.tabIndex=day===cursor?0:-1;
        button.setAttribute('aria-label',dateLabel.format(day)+(archived?'，此週有封存週報':''));
        button.setAttribute('aria-pressed',String(day>=start&&day<=end));
        if(day===max)button.setAttribute('aria-current','date');
        if(day===start||day===end)button.dataset.endpoint='';
        if(archived)button.dataset.archived='';
        cell.append(button);
      }
      rows.push(row);
    }
    grid.replaceChildren(...rows);
    const selected=currentRange();
    const frozen=archives.has(calendarWeek(selected));
    byId('period-selection').textContent=selected.start+(start===end?'':' 至 '+selected.end)+
      (awaitingEnd?' · 再選迄日，或套用單日':frozen?' · 封存週報':'');
    if(focus)focusDay();
  }

  function showMonth(target){
    month=target;
    cursor=clamp(month);
    render();
    if(document.activeElement===document.body||document.activeElement?.disabled) focusDay();
  }

  function selectDay(day){
    if(awaitingEnd){
      end=Math.max(start,day);
      start=Math.min(start,day);
    }else start=end=day;
    awaitingEnd=!awaitingEnd;
    cursor=day;
    render(true);
  }

  open.addEventListener('click',()=>{
    const context=getContext();
    min=isoStart(context.min);max=isoStart(context.max);archives=new Set(context.archives);
    const options=[];
    for(let first=monthOf(max);first>=monthOf(min);first=shiftMonth(first,-1)){
      options.push(new Option(monthLabel.format(first),localKey(first).slice(0,7)));
    }
    jump.replaceChildren(...options);
    start=clamp(isoStart(context.start));end=clamp(isoStart(context.end));
    cursor=end;month=monthOf(cursor);awaitingEnd=false;
    render();
    dialog.showModal();
    focusDay();
  });
  previous.addEventListener('click',()=>showMonth(shiftMonth(month,-1)));
  next.addEventListener('click',()=>showMonth(shiftMonth(month,1)));
  jump.addEventListener('change',()=>showMonth(isoStart(jump.value+'-01')));
  grid.addEventListener('click',event=>{
    const button=event.target.closest('button[data-day]');
    if(button&&!button.disabled)selectDay(isoStart(button.dataset.day));
  });
  grid.addEventListener('keydown',event=>{
    const button=event.target.closest('button[data-day]');
    if(!button||event.altKey||event.metaKey||event.ctrlKey)return;
    const day=isoStart(button.dataset.day);
    const offsets={ArrowLeft:-1,ArrowRight:1,ArrowUp:-7,ArrowDown:7};
    let target;
    if(Object.hasOwn(offsets,event.key))target=day+offsets[event.key]*dayMs;
    else if(event.key==='Home')target=weekStart(day);
    else if(event.key==='End')target=weekStart(day)+6*dayMs;
    else if(event.key==='PageUp'||event.key==='PageDown'){
      const targetMonth=shiftMonth(day,event.key==='PageUp'?-1:1);
      target=Math.min(targetMonth+(Number(button.dataset.day.slice(-2))-1)*dayMs,shiftMonth(targetMonth,1)-dayMs);
    }else return;
    event.preventDefault();
    cursor=clamp(target);month=monthOf(cursor);render(true);
  });

  const commit=choice=>{
    dialog.close();
    apply(choice);
  };
  byId('period-apply').addEventListener('click',()=>commit({range:currentRange()}));
  byId('period-current').addEventListener('click',()=>commit({week:localKey(weekStart(max))}));
  byId('period-recent').addEventListener('click',()=>commit({week:localKey(weekStart(max)-7*dayMs)}));
}

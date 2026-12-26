try {
  const saved = localStorage.getItem('psirt-appearance');
  if (saved === 'light' || saved === 'dark') {
    document.querySelector('meta[name="color-scheme"]').content = saved;
  }
} catch {}

// This classic script is in the HTML, so it also runs when a dashboard module fails to load.
(() => {
  let finished=false;
  const finish=failed=>{
    if(finished)return;
    finished=true;
    clearTimeout(timer);
    const show=()=>{
      document.getElementById('startup-loading').hidden=true;
      if(failed){
        document.getElementById('skeleton').hidden=true;
        document.getElementById('startup-recovery').hidden=false;
      }
    };
    if(document.getElementById('startup-loading'))show();
    else document.addEventListener('DOMContentLoaded',show,{once:true});
  };
  const timer=setTimeout(()=>finish(true),20000);
  window.addEventListener('error',event=>{
    if(event.target?.id==='dashboard-entry')finish(true);
  },true);
  window.addEventListener('psirt-start-failed',()=>finish(true),{once:true});
  window.addEventListener('psirt-start-ready',()=>finish(false),{once:true});
})();

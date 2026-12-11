try {
  const saved = localStorage.getItem('psirt-appearance');
  if (saved === 'light' || saved === 'dark') {
    document.querySelector('meta[name="color-scheme"]').content = saved;
  }
} catch {}

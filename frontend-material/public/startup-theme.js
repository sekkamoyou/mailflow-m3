try {
  const theme = localStorage.getItem('mailflow_material_theme');
  if (theme === 'light' || theme === 'dark') {
    document.documentElement.setAttribute('data-material-theme', theme);
  }
} catch {
  // Use the system appearance when browser storage is unavailable.
}

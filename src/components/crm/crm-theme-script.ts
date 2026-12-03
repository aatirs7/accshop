/** Where the admin CRM remembers light or dark on this device. */
export const CRM_THEME_KEY = "crm-theme";
const KEY = CRM_THEME_KEY;

/** Runs before paint so the admin never flashes the storefront colours. */
export function crmThemeScript(fontClasses: string): string {
  return `(function(){try{var t=localStorage.getItem(${JSON.stringify(KEY)})==='light'?'light':'dark';var b=document.body;b.classList.add('crm','crm-'+t);${JSON.stringify(fontClasses)}.split(' ').forEach(function(c){if(c)b.classList.add(c)});}catch(e){}})();`;
}


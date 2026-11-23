import palette from '../../../types/src/appearance-palette.json';

const declarations = (colors: typeof palette.light) => Object.entries(colors)
  .map(([role, value]) => `--aglit-color-${role.replace(/[A-Z]/g, character => '-' + character.toLowerCase())}:${value}`).join(';');

/** Standalone management pages use the same palette as the app; embedded views inherit it. */
export const managementAppearanceStyle = `
:root{color-scheme:light;${declarations(palette.light)}}
:root.dark{color-scheme:dark;${declarations(palette.dark)}}
@media(prefers-color-scheme:dark){:root:not(.light){color-scheme:dark;${declarations(palette.dark)}}}
`;

export const managementAppearanceScript = `(()=>{
const root=document.documentElement;
const apply=()=>{let preference;try{preference=localStorage.getItem('aglit:appearance')}catch{}
const dark=preference==='dark'||(preference!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);
root.classList.toggle('dark',dark);root.classList.toggle('light',!dark);};
apply();matchMedia('(prefers-color-scheme: dark)').addEventListener('change',apply);
addEventListener('storage',event=>{if(event.key==='aglit:appearance')apply()});
addEventListener('aglit:appearance-change',apply);
})();`;

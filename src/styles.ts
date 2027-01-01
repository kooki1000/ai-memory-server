// The look of the console and the sign-in pages. Light or dark follows the device.

export const STYLES = `
@font-face{font-family:Geist;src:url(/fonts/geist.woff2) format("woff2");font-weight:100 900;font-display:swap}
:root{color-scheme:light dark;
  --ground:#f9f9f9;--surface:#fff;--sunk:#f5f5f6;--head:#fafafa;--line:#e6e8ea;--edge:#dcdfe2;--field:#8a8a90;
  --ink:#161618;--muted:#6a6a70;--accent:#161618;--accent-hover:#36363a;--on-accent:#fff;--focus:#406ed7;
  --danger:#bb3027;--danger-soft:#fdf3f1;--orange:#a84a28;--orange-line:#e3a28d;--orange-soft:#fef8f4;
  --shade:rgba(22,22,24,.42);--lift:0 1px 2px rgba(22,22,24,.06)}
@media (prefers-color-scheme:dark){:root{
  --ground:#0f0f11;--surface:#17171a;--sunk:#212125;--head:#1c1c1f;--line:#2a2a2f;--edge:#38383f;--field:#74747e;
  --ink:#f0f0f2;--muted:#a3a3ab;--accent:#f0f0f2;--accent-hover:#fff;--on-accent:#161618;--focus:#8fabf0;
  --danger:#ff9d93;--danger-soft:#2f1c1b;--orange:#f0a78e;--orange-line:#6d4536;--orange-soft:#2a1e19;
  --shade:rgba(0,0,0,.62);--lift:none}}

*,*::before,*::after{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);
  font:400 14px/1.5 Geist,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;-webkit-font-smoothing:antialiased}
.am{container-type:inline-size;position:relative;min-height:100vh}
h1,h2,p,dl,dd,ul,ol,fieldset,form{margin:0;padding:0}
ul,ol{list-style:none}
h1{font-size:28px;line-height:1.25;font-weight:500;letter-spacing:-.025em}
h2{font-size:17px;line-height:1.35;font-weight:500;letter-spacing:-.012em}
strong{font-weight:500}
code,.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.93em;overflow-wrap:anywhere}
.muted{color:var(--muted)}
a{color:var(--accent)}
:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
svg{flex:none;display:block}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}

/* Buttons and fields */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;padding:0 14px;border:1px solid var(--edge);border-radius:8px;background:var(--surface);color:var(--ink);font:inherit;font-weight:500;text-decoration:none;white-space:nowrap;box-shadow:var(--lift);cursor:pointer}
.btn[hidden]{display:none}
.btn:hover{background:var(--sunk)}
.btn.primary{background:var(--accent);border-color:var(--accent);color:var(--on-accent)}
.btn.primary:hover{background:var(--accent-hover);border-color:var(--accent-hover)}
.btn.danger{color:var(--danger)}
.btn.danger:hover{background:var(--danger-soft)}
.btn.danger.primary{background:var(--danger);border-color:var(--danger);color:var(--surface)}
.btn.quiet{border-color:transparent;background:transparent;box-shadow:none;padding:0 10px}
.btn.quiet:hover{background:var(--sunk)}
.btn.small{min-height:32px;padding:0 12px}
.btn.icon{width:32px;min-height:32px;padding:0}
.field{display:block;width:100%;min-height:36px;padding:7px 12px;border:1px solid var(--edge);border-radius:8px;background:var(--surface);color:var(--ink);font:inherit}
.field:hover{border-color:var(--field)}
select.field{appearance:none;padding-right:30px;background-image:linear-gradient(45deg,transparent 50%,var(--muted) 50%),linear-gradient(135deg,var(--muted) 50%,transparent 50%);background-size:4px 4px,4px 4px;background-position:right 16px center,right 12px center;background-repeat:no-repeat;cursor:pointer}
.field:focus-visible{outline-offset:-1px}
.field[aria-invalid=true]{border-color:var(--danger)}
.label{display:block;margin-bottom:6px;font-weight:500}
.brand{display:flex;align-items:center;gap:10px;font-size:17px;font-weight:500;letter-spacing:-.015em;color:var(--ink)}
.tile{display:flex;align-items:center;justify-content:center;flex:none;width:40px;height:40px;border:1px solid var(--line);border-radius:10px;background:var(--sunk);color:var(--muted)}
.tile.orange{border-color:transparent;background:var(--orange-soft);color:var(--orange)}
.tile.red{border-color:transparent;background:var(--danger-soft);color:var(--danger)}

/* Console frame */
.shell{display:flex;min-height:100vh}
.side{position:sticky;top:0;flex:0 0 256px;height:100vh;display:flex;flex-direction:column;padding:24px 20px 20px}
.side .brand{padding:0 0 20px;border-bottom:1px solid var(--line)}
.nav{display:flex;flex-direction:column;gap:4px;margin-top:20px}
.nav a{display:flex;align-items:center;gap:11px;width:100%;min-height:44px;padding:0 12px;border:1px solid transparent;border-radius:12px;color:var(--muted);font-size:15px;text-decoration:none}
.nav a:hover{color:var(--ink)}
.nav a[aria-current=page]{border-color:var(--line);background:var(--surface);color:var(--ink);font-weight:500;box-shadow:var(--lift)}
.nav .count{margin-left:auto;color:var(--muted);font-size:13px;font-weight:400;font-variant-numeric:tabular-nums}
.foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:auto;padding:10px 8px 10px 14px;border:1px solid var(--line);border-radius:14px;background:var(--surface);box-shadow:var(--lift)}
.foot div{min-width:0;line-height:1.4}
.foot strong,.foot span{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.foot span{color:var(--muted);font-size:13px}
.main{flex:1 1 0;min-width:0;margin:10px 10px 10px 0;padding:28px 28px 40px;border:1px solid var(--line);border-radius:24px;background:var(--surface)}
.wrap{max-width:1240px;margin:0 auto;display:grid;gap:16px}
.wrap>*{min-width:0}
.head{padding-bottom:8px}
.head p{margin-top:4px;color:var(--muted)}
.card{border:1px solid var(--line);border-radius:16px;background:var(--surface);box-shadow:var(--lift)}
.pad{padding:20px 22px 24px}
.pad h2+p{margin-top:3px;color:var(--muted)}
.chead{padding:18px 22px 16px}
.chead p{margin-top:3px;color:var(--muted)}
.cfoot{padding:14px 22px;border-top:1px solid var(--line);color:var(--muted)}
.empty{padding:48px 24px;border-top:1px solid var(--line);text-align:center;color:var(--muted)}
.empty strong{display:block;margin-bottom:4px;color:var(--ink)}
.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:20px}

/* Connected apps */
.grid{width:100%;border-collapse:separate;border-spacing:0;table-layout:fixed}
.grid th{padding:10px 16px 10px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);background:var(--head);color:var(--muted);font-size:13px;font-weight:400;text-align:left}
.grid td{padding:16px 16px 16px 0;border-bottom:1px solid var(--line);vertical-align:middle;overflow-wrap:anywhere}
.grid th:first-child,.grid td:first-child{padding-left:22px}
.grid th:last-child,.grid td:last-child{padding-right:22px}
.grid tbody tr:last-child td{border-bottom:0}
.grid .soft{color:var(--muted)}
.apps .c-app{width:32%}.apps .c-access{width:24%}.apps .c-date{width:14%}.apps .c-used{width:15%}.apps .c-off{width:15%}
.log .c-app{width:32%}.log .c-did{width:35%}.log .c-date{width:33%}
.apps .who{display:flex;align-items:center;gap:14px}
.apps .who>div{min-width:0}
.apps .access{display:flex;align-items:center;gap:8px}
.apps .access .field{max-width:164px}
.js .apps .access .save{display:none}
.js .apps .access.changed .save{display:inline-flex}
.apps td:last-child,.apps th:last-child{text-align:right}
.meta{display:none;color:var(--muted);font-size:13px}
.log td{padding-top:13px;padding-bottom:13px}
.cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}
.cols>*{min-width:0}
.steps{display:grid;gap:18px;margin-top:18px;counter-reset:s}
.steps>li{position:relative;padding-left:36px;counter-increment:s}
.steps>li::before{content:counter(s);position:absolute;left:0;top:-1px;width:24px;height:24px;border-radius:50%;background:var(--sunk);color:var(--muted);font-size:13px;font-weight:600;line-height:24px;text-align:center}
.addr{display:flex;gap:8px;margin-top:8px}
.addr .field{display:flex;align-items:center;min-width:0;background:var(--sunk);user-select:all}

/* Dialog and message */
.veil{position:fixed;inset:0;z-index:5;display:flex;align-items:flex-start;justify-content:center;overflow:auto;padding:18vh 16px 16px;background:var(--shade)}
.dialog{width:100%;max-width:448px;padding:24px;border-radius:18px;background:var(--surface);box-shadow:0 16px 48px rgba(10,10,20,.24)}
.dialog h2{font-size:18px}
.dialog p{margin-top:8px}
.dialog .acts{justify-content:flex-end;margin-top:24px}
.toast{position:fixed;left:50%;bottom:24px;z-index:4;display:flex;align-items:center;gap:8px;width:max-content;max-width:calc(100% - 32px);transform:translateX(-50%);padding:8px 8px 8px 18px;border-radius:10px;background:#161618;color:#f4f4f6;box-shadow:0 8px 24px rgba(10,10,20,.22)}
.toast .btn{min-height:32px;padding:0 10px;border-color:transparent;background:transparent;box-shadow:none;color:#fff;text-decoration:underline;text-underline-offset:3px}
.toast .btn:hover{background:#36363d}

/* Sign-in pages */
.gate{display:flex;flex-direction:column;align-items:center;min-height:100vh;padding:56px 20px 48px}
.gate>.brand{padding:0 0 24px}
.door{width:100%;max-width:448px;padding:32px}
.door>*+*,.door form>*+*{margin-top:20px}
.door h1{font-size:24px;overflow-wrap:anywhere}
.door h1+p{margin-top:6px}
.door .tile+h1{margin-top:18px}
.facts{display:grid;grid-template-columns:112px minmax(0,1fr);gap:9px 12px;padding:14px 16px;border-radius:8px;background:var(--sunk)}
.facts dt{color:var(--muted)}
.facts dd{font-weight:500;overflow-wrap:anywhere}
.door fieldset{border:0;min-width:0}
.door legend{padding:0;margin-bottom:8px;font-weight:500}
.pick{display:flex;gap:12px;padding:12px 14px;border:1px solid var(--edge);border-radius:8px;cursor:pointer}
.pick+.pick{margin-top:8px}
.pick:has(input:checked){border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.pick input{flex:none;width:18px;height:18px;margin:2px 0 0;accent-color:var(--accent)}
.pick span{font-weight:500}
.pick span span{display:block;color:var(--muted);font-weight:400}
.door .acts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:24px}
.door .acts.one{grid-template-columns:minmax(0,1fr)}
.door .acts .btn{min-height:44px}
.door .field{min-height:44px;border-color:var(--field);font-size:16px}
.note{padding:12px 14px;border:1px solid var(--orange-line);border-radius:10px;background:var(--orange-soft);color:var(--orange)}
.err{margin-top:8px;color:var(--danger)}
.box{padding:12px 14px;border-radius:8px;background:var(--sunk)}

/* Smaller laptops */
@container (max-width:1200px){
  .main{padding:24px 20px 32px}
  .side{flex-basis:224px;padding:20px 14px 14px}
  .apps .c-app{width:30%}.apps .c-access{width:28%}.apps .c-date{width:13%}.apps .c-used{width:13%}.apps .c-off{width:16%}
}
/* Phones and tablets */
@container (max-width:960px){
  .shell{display:block}
  .side{position:relative;display:block;height:auto;padding:14px 16px 10px}
  .side .brand{padding:5px 0 14px;border:0}
  .nav{flex-direction:row;gap:4px;margin-top:0}
  .nav svg,.nav .count{display:none}
  .nav a{width:auto;min-height:44px;font-size:14px}
  .foot{position:absolute;top:14px;right:6px;margin:0;padding:0;border:0;background:none;box-shadow:none}
  .foot div{display:none}
  .main{margin:0;padding:22px 16px 40px;border-width:1px 0 0;border-radius:22px 22px 0 0}
  .btn,.btn.small,.field{min-height:44px}
  .btn.icon{width:44px}
  .field{font-size:16px}
  .addr .field{font-size:13px}
  .grid thead{display:none}
  .meta{display:block}
  .apps,.apps tbody{display:block}
  .apps{border-top:1px solid var(--line)}
  .apps tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:12px 8px;padding:16px;border-bottom:1px solid var(--line)}
  .apps tr:last-child{border-bottom:0}
  .apps td,.apps td:first-child,.apps td:last-child{padding:0;border:0}
  .apps td:first-child{grid-column:1/-1}
  .apps .xs{display:none}
  .apps .access .field{max-width:none}
  .log,.log tbody{display:block}
  .log tr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 12px;padding:12px 16px;border-top:1px solid var(--line)}
  .log td,.log td:first-child,.log td:last-child{padding:0;border:0}
  .log td:nth-child(2){grid-row:2}
  .chead{padding:16px 16px 14px}
  .pad{padding:16px}
  .cols{grid-template-columns:minmax(0,1fr)}
  .cfoot{padding-left:16px;padding-right:16px}
  .dialog .acts .btn{flex:1 1 auto}
  .gate{padding:28px 16px 32px}
  .gate>.brand{padding-bottom:18px}
  .door{padding:22px 18px}
}
`;

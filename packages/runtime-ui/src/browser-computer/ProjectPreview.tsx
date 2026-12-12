import { revenue } from './projects';

export function Festival({title, palette, mini = false}: {title: string; palette: string; mini?: boolean}) {
  const ocean = palette === 'Ocean';
  const lilac = palette === 'Lilac';
  return <div style={{position:'relative', width:'100%', height:'100%', overflow:'hidden', containerType:'inline-size',
    color: ocean ? '#d1ffe9' : '#30142e', background: ocean ? '#103166' : lilac ? '#dfcdfc' : '#ffd7ad'}}>
    <svg viewBox="0 0 1000 600" preserveAspectRatio="xMidYMid slice" style={{position:'absolute', inset:0, width:'100%', height:'100%'}} aria-hidden>
      <circle cx="735" cy="250" r="210" fill={ocean ? '#2ed9ec' : lilac ? '#ae79eb' : '#ff592d'}/>
      {Array.from({length: 37}, (_, i) => <path key={i}
        d={'M-10 ' + (430 + i*7) + ' Q245 ' + (140 + i*14) + ' 510 ' + (360 + 6*i) + ' T1050 ' + (265 + 10*i)}
        stroke={ocean ? '#49ffc7' : lilac ? '#512699' : '#741255'} strokeWidth={3 + i/5} fill="none"/>)}
    </svg>
    <div style={{position:'relative', textAlign:'left', padding: mini ? '7px' : '4cqw'}}>
      {!mini && <div style={{fontSize:'2.3cqw',fontWeight:600,letterSpacing:'.1em'}}>OPEN AIR • SAN FRANCISCO</div>}
      <strong style={{display:'block',marginTop:mini ? 0 : '2cqw', maxWidth:'72%',overflowWrap:'anywhere',fontWeight:900,
        lineHeight:0.96,letterSpacing:'-.06em',fontSize: mini ? 'min(14cqw, 22px)' : title.length > 16 ? '7cqw' : '11cqw'}}>{title}</strong>
    </div>
  </div>;
}

export function BudgetSummary({tickets}: {tickets: string}) {
  return <div style={{width:'100%',height:'100%',background:'#e4f6ed',color:'#114833',containerType:'inline-size',display:'grid',alignContent:'center',gap:4,padding:'0 7px 10px',textAlign:'left'}}>
    <span style={{fontSize:10}}>{tickets} × $40</span>
    <strong style={{fontSize:'min(16px, 20cqw)',letterSpacing:'-.04em',whiteSpace:'nowrap'}}>{revenue(tickets)}</strong>
    <span style={{display:'block',background:'#c0e7d6',height:5,borderRadius:4}}>
      <span style={{display:'block',height:'100%',background:'#21875d',width:Math.min(100, Number(tickets)/5)+'%',borderRadius:4}}/>
    </span>
  </div>;
}

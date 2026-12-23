/**
 * The original Solzen open-book artwork, copied unchanged from the Solzen login page
 * (`StudyBook`, the version coloured for dark green). Shapes and colours must stay as they are.
 * Only the empty margin around the drawing is trimmed, and it is shown still.
 */
export function BookArt({ className }: { className?: string }) {
const id = 's-book-';
const paint=(key:string)=>'url(#'+id+key+')';
const page='M320 304 Q270 237 123 240 L77 340 Q228 326 320 382Z';
return <svg className={className} viewBox="40 44 560 372" aria-hidden="true">
<defs>
<linearGradient id={id+'paper'} x2="1" y2=".15"><stop stopColor="#fff9de"/><stop offset=".34" stopColor="#fffef3"/><stop offset=".8" stopColor="#e9d6a7"/><stop offset="1" stopColor="#fff2bd"/></linearGradient>
<radialGradient id={id+'light'}><stop stopColor="#fff7c1"/><stop offset=".32" stopColor="#f3c965" stopOpacity=".51"/><stop offset="1" stopColor="#ffc345" stopOpacity="0"/></radialGradient>
<linearGradient id={id+'beam'} x2="0" y2="1"><stop stopColor="#ffea9e" stopOpacity="0"/><stop offset="1" stopColor="#ffea9e" stopOpacity=".5"/></linearGradient>
</defs>
<ellipse cx="320" cy="402" rx="176" ry="10" fill="#001e1b" opacity=".26"/>
<g>
<path d="M320 361L100 67H540Z" fill={paint('beam')}/>
<g fill="none" stroke="#9dffda" opacity=".4" strokeDasharray="2 7">
<ellipse cx="320" cy="204" rx="253" ry="92" transform="rotate(-17 320 204)"/>
<ellipse cx="320" cy="204" rx="238" ry="135" transform="rotate(16 320 204)"/>
</g>
<g stroke="#93ffde" strokeWidth="2" fill="none">
{[0,60,120].map(a=><ellipse key={a} cx="320" cy="113" rx="62" ry="22" transform={'rotate('+a+' 320 113)'}/>)}
<circle cx="320" cy="113" r="8" fill="#ffdf90" stroke="none"/><circle cx="381" cy="113" r="5" fill="#fff7db"/>
</g>
<g fontFamily="Georgia" fontStyle="italic" fontSize="32" fill="#fbe8b4">
<text x="131" y="149" transform="rotate(-13 131 149)">E = mc²</text>
<text x="432" y="104" fontSize="48">π</text>
<text x="231" y="220" fontSize="44">∫</text>
<text x="392" y="209" transform="rotate(12 392 209)">a² + b²</text>
</g>
<path d="M100 206l42 -40 9 55z M139 210l-1 -8 10 2" fill="none" stroke="#96efcf" strokeWidth="2"/>
{[1,-1].map(side=><g key={side} transform={side===1?'':'translate(640 0) scale(-1 1)'}>
<path d="M320 325L114 249 55 364Q218 351 312 401H320Z" fill="#02352c" stroke="#e8c279" strokeWidth="4"/>
{Array.from({length:7},(_,i)=><path key={i} d={page} transform={'translate(0 '+(19-i*3)+')'} fill="#f6dda8" stroke="#b88b49" strokeWidth=".8"/>)}
<path d={page} fill={paint('paper')} stroke="#fff4cd" strokeWidth="2"/>
{Array.from({length:8},(_,i)=><path key={i} d={'M'+(139-i*3)+' '+(258+i*9)+' Q237 '+(255+i*9)+' 292 '+(301+i*8)} fill="none" stroke="#987c4a" opacity=".33" strokeWidth="1.5"/>)}
</g>)}
<ellipse cx="320" cy="302" rx="120" ry="111" fill={paint('light')}/>
{Array.from({length:45},(_,i)=><circle key={i} cx={106+i*97%435} cy={100+i*67%218} r={.8+i%4*.6} fill="#fff1bb"/>)}
{[[94,105],[523,158],[282,252],[394,61]].map(([x,y])=><path key={x} transform={'translate('+x+' '+y+')'} d="M0 -15Q1 0 12 0Q1 0 0 15Q-1 0 -12 0Q-1 0 0 -15" fill="#fff1ae"/>)}
</g></svg>
}

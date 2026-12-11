import { CATEGORIES } from '../../src/core.js';

// プレイヤーに描画された1ページを検査する。Harnessと編集画面の仕上げチェックで共用。
export async function inspectSlideLayout(cdp) {
  const layoutIssues = await cdp.evaluate(`(() => {
    const stage=document.getElementById('stage').getBoundingClientRect();
    const footer=document.querySelector('.slide-footer').getBoundingClientRect();
    const heading=document.querySelector('h1');
    const blocks=[...document.querySelectorAll('#slide-content [data-block]')];
    const issues=[];
    const add=(message,el)=>issues.push({message,elementKey:el.dataset.element});
    if(slideStudio.player.slide.layout==='document') {
      for(const el of [heading,...blocks].filter(Boolean)){
        const r=el.getBoundingClientRect();
        if(r.left<stage.left-1||r.top<stage.top-1||r.right>stage.right+1||r.bottom>stage.bottom+1)add(el.textContent||el.alt||'画像',el);
        if(el.clientWidth&&el.scrollWidth>el.clientWidth+2)add('文字の幅: '+el.textContent.slice(0,25),el);
      }
      return issues;
    }
    const h=heading?.getBoundingClientRect();
    // 年表（timeline）は年・出来事を列の外へ広げて上下交互に置くため、列ではなく文字の箱で測る。
    for(const block of [heading,...blocks].filter(Boolean)) {
      const el=block.matches('.layout-timeline .blocks > [data-block]') ? block.querySelector('.block-body') : block;
      const r=el.getBoundingClientRect();
      if(r.left < stage.left || r.right > stage.right || r.bottom > footer.top-10 || el.scrollWidth > el.clientWidth+2 || el.scrollHeight > el.clientHeight+2) {const t=el.textContent.trim();add(t.length>30?t.slice(0,30)+'…':t,block);}
    }
    for(const el of blocks) if(h && el.getBoundingClientRect().top < h.bottom-1) add('見出しと本文が重なっています',el);
    return issues;
  })()`);
  // デザイン規格：右上SAKUSURA・右下ページ番号・左下表題、見出し40px・本文28px、文字は2階調のグレー。
  const designIssues = await cdp.evaluate(`(() => {
    const stage=document.getElementById('stage').getBoundingClientRect();
    const issues=[]; const css=el=>getComputedStyle(el);
    const add=(message,el)=>{
      const target=el?.closest('[data-element], [data-format-element]');
      issues.push({message,elementKey:target?.dataset.element??target?.dataset.formatElement});
    };
    // 講義のCSS（LLMにおまかせ・CSSテンプレート）があれば見た目の規格（位置・文字サイズ・色・書体）は検査せず、構成ルールが自由（rules: free）なら構成の規格を検査しない。
    const appearance=slideStudio.player.slide.appearance;
    const themed=!!(appearance ? appearance.css : slideStudio.player.lecture.theme?.css), free=slideStudio.player.lecture.rules==='free';
    const corner=(id,label,right,bottom)=>{ const el=document.getElementById(id); const r=el.getBoundingClientRect();
      if(!el.textContent.trim()) add(label+'が空です',el);
      if((r.left+r.right)/2 > stage.left+stage.width/2 !== right || (r.top+r.bottom)/2 > stage.top+stage.height/2 !== bottom) add(label+'の位置が違います',el); };
    if(!themed){ corner('brand','右上のSAKUSURA',true,false); corner('slide-number','右下のページ番号',true,true); corner('lecture-title','左下の表題',false,true); }
    if(!free && document.getElementById('brand').textContent.trim()!=='SAKUSURA') add('右上はSAKUSURAです',document.getElementById('brand'));
    if(document.getElementById('slide-number').textContent.trim()!==String(slideStudio.player.index+1).padStart(2,'0')) add('ページ番号が違います');
    const layout=slideStudio.player.slide.layout, freeform=slideStudio.player.slide.document?.freeform===true;
    if(!free && layout==='title' && slideStudio.player.lecture.demo!==true && !/^#\\d+$/.test(document.querySelector('.deck-number')?.textContent||'')) add('サムネイルに #演題番号 がありません');
    const heading=document.querySelector('h1');
    const normalHeadingSize=heading&&!heading.hasAttribute('data-format-size');
    if(!themed && !freeform && normalHeadingSize && !['title','message'].includes(layout) && css(heading).fontSize!=='40px') add('見出しが40pxではありません',heading);
    if(!themed) for(const el of document.querySelectorAll('.block-text:not([data-format-size])')) if(css(el).fontSize!=='28px') add('本文が28pxではありません',el);
    if(!themed && normalHeadingSize && layout==='message' && css(heading).fontSize!==(slideStudio.player.slide.people?.length ? '68px' : '76px')) add('一文スライドの一文が76px（人物紹介つきは68px）ではありません',heading);
    // 本文の下のまとめの一文：28px・1行に収まること（省略記号で切れていないこと）
    for(const el of document.querySelectorAll('.slide-note')) {
      if(!themed && !el.hasAttribute('data-format-size') && css(el).fontSize!=='28px') add('まとめの一文が28pxではありません',el);
      if(el.scrollWidth>el.clientWidth+1) add('まとめの一文が1行に収まりません: '+el.textContent.slice(0,20),el);
      // 本文・画像の下端が、まとめの一文の線より上にあること（16pxの余白）
      const top=el.getBoundingClientRect().top;
      for(const other of document.querySelectorAll('.blocks .block-text, .blocks .block-detail, .blocks .block-label, .blocks img, .slide-image')) if(other.getBoundingClientRect().bottom>top-16) { add('本文がまとめの一文に近すぎるか重なっています: '+(other.textContent||other.alt||'画像').slice(0,20),other); break; }
    }
    const grays=new Set(['rgb(51, 51, 51)','rgb(118, 118, 118)','rgb(138, 138, 138)']);
    if(!themed) for(const el of document.querySelectorAll('#slide-content *')) if(!el.closest('[data-format-color]')&&el.childNodes.length&&[...el.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())&&!grays.has(css(el).color)) add('グレー以外の文字色: '+el.textContent.slice(0,20),el);
    if(!free && layout==='message' && document.querySelector('#slide-content [data-block]')) add('一文スライドに本文があります',document.querySelector('#slide-content [data-block]'));
    // カテゴリの配色（左端の帯の色）と、サムネイルのカテゴリ名
    const category=${JSON.stringify(CATEGORIES)}[appearance ? appearance.category : slideStudio.player.lecture.category];
    if(category && !themed){
      if(css(document.getElementById('stage')).getPropertyValue('--primary').trim()!==category.colors.primary) add('カテゴリの配色が反映されていません');
      if(layout==='title' && document.querySelector('.category-tag')?.textContent!==category.name) add('サムネイルにカテゴリ名がありません');
    }
    if(!themed && !freeform && heading && !heading.querySelector('[data-format-font]') && !/Noto Sans JP|BIZ UDPGothic/.test(css(heading).fontFamily)) add('書体が規格外です',heading);
    // 画像の上のラベル：スライドの外にはみ出さない・ラベル同士が重ならない
    const tags=[...document.querySelectorAll('.image-label span')].map(el=>({el,text:el.textContent,r:el.getBoundingClientRect()}));
    for(const t of tags) if(t.r.left<stage.left||t.r.right>stage.right||t.r.top<stage.top||t.r.bottom>stage.bottom) add('ラベルがはみ出しています: '+t.text,t.el);
    for(let i=0;i<tags.length;i++) for(let j=i+1;j<tags.length;j++){const a=tags[i].r,b=tags[j].r; if(a.left<b.right-2&&b.left<a.right-2&&a.top<b.bottom-2&&b.top<a.bottom-2) add('ラベルが重なっています: '+tags[i].text+' / '+tags[j].text,tags[i].el);}
    // 編集画面で足した図形・文字：スライドの内側・左端の帯や固定要素（SAKUSURA・ページ番号・表題）と重ならない。
    // 文字は28px／40px・グレー2階調・枠からはみ出さない・見出しや本文の文字と重ならない。
    const overlap=(a,b)=>a.left<b.right-2&&b.left<a.right-2&&a.top<b.bottom-2&&b.top<a.bottom-2;
    const measurePanel=document.querySelector('.ecg-measure-panel');
    if(measurePanel){
      const wave=measurePanel.querySelector('.em-wave'), grid=measurePanel.querySelector('.em-grid');
      if(!wave||!grid||css(wave).fill!=='none'||css(grid).fill!=='none') add('カテゴリBの計測図に波形・方眼のスタイルが適用されていません',measurePanel);
      const bounds=measurePanel.getBoundingClientRect();
      const block=[...document.querySelectorAll('#slide-content .blocks > [data-block]')].find(block=>overlap(bounds,block.getBoundingClientRect()));
      if(block) add('カテゴリBの計測図と本文が重なっています',block);
    }
    const fixed=['brand','slide-number','lecture-title'].map(id=>document.getElementById(id).getBoundingClientRect());
    const band=document.getElementById('stage').getBoundingClientRect().left+69*stage.width/1920;
    const texts=[...document.querySelectorAll('#slide-content .heading-text, #slide-content .block-text, #slide-content .block-label, #slide-content .block-detail, #slide-content .slide-note')].map(el=>el.getBoundingClientRect());
    for(const el of document.querySelectorAll('.shape-layer .shape')) {
      const r=el.getBoundingClientRect(), name=el.classList.contains('shape-text')?'追加した文字「'+el.textContent.slice(0,12)+'」':'追加した図形（'+el.dataset.element+'）';
      if(r.left<band-1||r.right>stage.right+1||r.top<stage.top-1||r.bottom>stage.bottom+1) add(name+'がスライドの外または左端の帯にはみ出しています',el);
      if(fixed.some(f=>overlap(r,f))) add(name+'がSAKUSURA・ページ番号・表題と重なっています',el);
      if(!el.classList.contains('shape-text')) continue;
      if(!themed && !el.hasAttribute('data-format-size') && !['28px','40px'].includes(css(el).fontSize)) add(name+'が28px／40pxではありません',el);
      if(!themed && !el.hasAttribute('data-format-color') && !grays.has(css(el).color)) add(name+'がグレー以外の文字色です',el);
      if(el.scrollWidth>el.clientWidth+2) add(name+'が枠からはみ出しています',el);
      if(texts.some(t=>overlap(r,t))) add(name+'が見出し・本文の文字と重なっています',el);
    }
    return [...new Map(issues.map(issue=>[JSON.stringify([issue.message,issue.elementKey]),issue])).values()];
  })()`);
  return { layoutIssues, designIssues };
}

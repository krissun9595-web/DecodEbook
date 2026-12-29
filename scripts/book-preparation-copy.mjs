// Shared wording for the local integration fixture and the independent 053
// staging build. The regular production build never applies these edits.
import {readFileSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import assert from 'node:assert/strict';
import {parseHTML} from 'linkedom';
import {assertNeutralCopy} from './product-copy.mjs';

const privacy=[
  'When you import a searchable book with account credits, Book Analysis sends the extracted text in sections to an AI service to build a private search index. We can process up to the first two million characters, even if you never ask a question. For PDFs, we index only text we can extract.',
  'We save the index with your book in your account. Your browser may keep a local copy. Open the same edition on another device to retrieve it automatically. Your chat history stays in the original browser.',
];
const about='Book Analysis prepares a private search index when you import a searchable book with account credits. The index follows your book across devices. AI Assistant answers from selected passages and recent chat.';
const daily='With account credits, you can search your books up to 200 times a day on any plan. Core and Ultra share this limit across devices. Each search counts once it starts, even if you don’t get a reply. The limit resets at 00:00 UTC.';
const faq={
  'How does AI Assistant search my book?':
    'When you import a searchable book with account credits, Book Analysis sends the extracted text in sections to an AI service. It builds a private index of up to the first two million characters. Core and Ultra use the same index to find passages. It syncs with your book and does not count toward your generated file storage limit.',
  'Why is book search paused when I still have credits?':
    daily+' Book indexing has separate daily limits of 5,000 passages per account and 20,000 across the service. These reset at the same time. You can still read saved books. If a limit stops your question before a reply starts, you pay no credits.',
  'What does Book Analysis cost?':
    'You pay once per edition in your account. The charge covers book structure and the first search index, even if you never ask a question. It varies with the amount of text processed. Credit History shows one Book Analysis charge. Reopening the same edition on another device and repairing the index are free. Answers are billed separately.',
  'A generation failed — was I charged?':
    'A failed generation costs no credits. If your book is ready to read but its search index is incomplete, you pay only for the book structure. We can finish the index when you open the book at no extra charge.',
};
const compare=[
  'When you import a searchable book with account credits, Book Analysis checks your balance and reserves credits for the book structure and a private search index. The final charge depends on how much text we process. We release unused credits.',
  'Core and Ultra share one index. You pay once for the same edition in your account, even across devices. Answers are billed separately.',
];
const landing=[
  ['Your browser saves a search index. AI Assistant uses selected passages and recent chat to answer your questions.',
   'Book Analysis saves a private search index with your book. AI Assistant answers from selected passages and recent chat.'],
  ['Your library is private by default. AI Assistant may send text in sections to an AI service, save a search index in your browser and use selected passages to answer.',
   'Your library is private by default. Book Analysis may send text in sections to an AI service and save a private search index with your book. AI Assistant uses selected passages to answer.'],
];
for(const part of [...privacy,about,daily,...Object.keys(faq),...Object.values(faq),...compare,...landing.map(pair=>pair[1])]){
  assertNeutralCopy(part,'book-analysis preview');
}
export function landingCopy(code){
  for(const [from,to] of landing){
    assert.equal(code.split(from).length,2);
    code=code.replace(from,to);
  }
  return code;
}

export function previewPages(outDir) {
  assert.ok(resolve(outDir)===resolve('.wrangler/book-053-dist') ||
    resolve(outDir).startsWith(join(tmpdir(),'decodebook-book-preview-')));
  const edit=(name,fn)=>{
    const path=join(outDir,name+'.html');
    const {document}=parseHTML(readFileSync(path,'utf8'));
    fn(document);
    assert.doesNotMatch(document.body.innerText,/when you first ask about a book|a new device or edition may need a new index|before checking your (credit )?balance/i);
    writeFileSync(path,document.toString());
  };
  edit('privacy',doc=>{
    const p=doc.querySelector('#book-search').nextElementSibling;
    p.textContent=privacy[0];
    p.nextElementSibling.textContent=privacy[1];
  });
  edit('about',doc=>{
    const link=doc.querySelector('a[href="/privacy#book-search"]');
    const p=link.parentNode;
    p.textContent=about+' ';p.append(link);
  });
  edit('docs/core-vs-ultra',doc=>{
    doc.querySelector('#chat-credits').insertAdjacentHTML('beforebegin',
      '<h2 id="book-analysis">Book Analysis</h2>'+compare.map(v=>'<p>'+v+'</p>').join(''));
    doc.querySelector('#chat-credits').nextElementSibling.insertAdjacentHTML('afterend','<p>'+daily+'</p>');
  });
  edit('faq',doc=>{
    const script=doc.querySelector('script[type="application/ld+json"]'), data=JSON.parse(script.textContent);
    for(const [question,answer] of Object.entries(faq)){
      const row=[...doc.querySelectorAll('.q')].find(q=>q.textContent===question);
      const saved=data.mainEntity.find(q=>q.name===question);
      if(question==='What does Book Analysis cost?'){
        assert.ok(!row&&!saved);
        const anchor=[...doc.querySelectorAll('h2')].find(h=>h.textContent==='Credits & Billing');
        anchor.insertAdjacentHTML('afterend','<p class="q" id="book-analysis">'+question+'</p><p>'+answer+'</p>');
        data.mainEntity.push({'@type':'Question',name:question,acceptedAnswer:{'@type':'Answer',text:answer}});
      }else{
        row.nextElementSibling.textContent=answer;
        saved.acceptedAnswer.text=answer;
      }
    }
    script.textContent=JSON.stringify(data);
    for(const [question,answer] of Object.entries(faq)){
      const rows=[...doc.querySelectorAll('.q')].filter(q=>q.textContent===question);
      assert.equal(rows.length,1);assert.equal(rows[0].nextElementSibling.textContent,answer);
      assert.equal(data.mainEntity.find(q=>q.name===question).acceptedAnswer.text,answer);
    }
  });
}

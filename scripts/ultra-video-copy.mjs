// Apply to the named build only. Check the source text so an outdated or
// already transformed page fails the build.
import {readFileSync,writeFileSync} from 'node:fs';
import {strict as assert} from 'node:assert';
import {assertNeutralCopy} from './product-copy.mjs';

const production=process.argv.includes('--production');
const ultra=production
  ? 'Verified accounts can use Ultra to render 8 seconds at 720p with ambient sound for 285 credits.'
  : 'The Ultra preview for selected accounts renders 8 seconds at 720p with ambient sound for 285 credits.';
function edit(file,changes){
  const path='.wrangler/book-053-dist/'+file;
  let copy=readFileSync(path,'utf8');
  for (const [from,to] of changes) {
    assert.equal(copy.split(from).length,2,file+' missing '+from);
    assertNeutralCopy(to,'video preview');
    copy=copy.replace(from,to);
  }
  writeFileSync(path,copy);
}
edit('docs/core-vs-ultra.html',[
  ['<td>195 per 5-second clip</td><td>Unavailable</td>',
   `<td>195 per 5-second clip</td><td>285 per clip · 8 seconds${production?'':' (preview)'}</td>`],
  ['Rendering can take longer than 5 seconds. New clips are available in Core only.',
   production ? 'Verified accounts can use Ultra to create 8 seconds of 720p video with ambient sound. Rendering can take longer than playback.' :
   'The Ultra preview is available to selected accounts and creates 8 seconds of 720p video with ambient sound. Rendering can take longer than playback.'],
  ['costs <strong>195 credits</strong> when the render completes.',
   'costs <strong>195 credits in Core</strong> or <strong>285 credits in Ultra</strong> when the render completes.'],
  ['You pay 195 credits when the new render completes.', 'You pay only for the new render when it completes.'],
]);
edit('llms.txt',[
  ['Only Core creates new clips. Each 5-second clip at 720p with ambient sound costs 195 credits to render.',
   'Core renders a 5-second clip at 720p with ambient sound for 195 credits. '+ultra],
]);
if(production){
  for(const file of ['pricing.html','features.html']) edit(file,[
    ['195 credits. ', '195 credits. '+ultra+' '],
  ]);
  edit('privacy.html',[
    ['Revised December 25, 2026','Revised January 1, 2027'],
    ['<h2>4. Storage, Retention &amp; Deletion</h2>',
      '<h2>4. Storage, Retention &amp; Deletion</h2>\n  <p>For an internal cost check, we may track AI usage on one designated test account for up to seven days. The extra records link requests to that account and include timing, usage counts, and outcomes. They exclude book text, questions, answers, and media. We delete these records within 30 days of each request or when the account is deleted. Regular credit and billing records are separate.</p>'],
  ]);
}


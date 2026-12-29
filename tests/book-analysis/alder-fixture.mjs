// Deterministic original field notes for Staging. Does not read the user's library,
// make API calls or run migrations. Generate the fixture with node and --write.
import JSZip from 'jszip';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import assert from 'node:assert/strict';

export const file=fileURLToPath(new URL('../../docs/qa/book-analysis-restore-2026-12-26/Alder-Coast-053.epub',import.meta.url));
export const title='The Alder Coast Survey';
export const question='Compare both Kestrel Relay entries. What dispatch code was stamped at Wren Pier, and what object was sealed in the night capsule at Otter Reach?';
export const facts=['KX-417','a violet glass key'];
const stations=[
  'Driftwood Landing','Cairn Island','Bracken Cove','Saltgrass Hollow','Nettle Sound','Windmill Ferry',
  'The Glass Dunes','Juniper Hill','Middle Bluff','Sandpiper Strand','Hazel Inlet','The North Steps',
  'Gull Haven','Stoneboat Point','Old Reed Mill','The Wash House','Long Meadow','Clover Bend',
  'Fossil Beach','South Narrows','Oyster Bank','The Sail Loft','Mallow Quay','Alder Head'
];
export const headings=stations.map((name,i)=>'Chapter '+(i+1)+': '+name);
const days=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const names='Ada Basil Cleo Dahlia Emma Felix Greta Hugo Iris Jules Kit Luca Maya Nell Oscar Pearl Quinn Rafi Sam Tia Uma Victor Willow Yara'.split(' ');
const birds=['a curlew','a pair of plovers','an oystercatcher','two swifts','a small flock of dunlin','a grey heron','a tern','a solitary gull','three sandpipers','a cormorant','a wagtail','a flock of starlings','two egrets','a hungry raven','a lone redshank','a family of ducks'];
const weather=['Fog covered the far bank','A mild breeze came in from the west','A sharp shower swept over the flats','The clouds parted','The mist lifted','A line of rain approached from the south','Fresh sunlight caught the roofs','A cold wind bent the grasses','The low sun slipped behind a cloud','A rainbow formed over the channel','The tide crept towards the sheds','The sea took on a milky sheen'];
const spots=['the ferry steps','the old lime kiln','the bend below the orchard','the edge of the common','the last house on the lane','the row of oyster sheds','the western slipway','the wind pump','the disused salt pans','the mouth of the stream','the flooded footpath','the old boathouse','the far end of the jetty','the reeds below the bridge','the fishermen’s cottages','the east side of the inlet'];
const finds=['a shard of green pottery','a worn brass buckle','a driftwood plank','a bleached oyster shell','a fragment of blue tile','an acorn cup','a patch of soft grey clay','a broken clay pipe','a small piece of chalk','a length of tarred rope','a smooth quartz pebble','a rusty iron ring','a tangle of fine netting','a spray of dried sea lavender','a scrap of sailcloth','a hand-carved cork float','a strand of bladderwrack','a cluster of barnacles'];
const calls=['the creak of the loading crane','the tapping of loose shutters','a distant dog barking','the slap of the water against the piles','the low hum of an engine','the calls of the returning boats','the rattle of a cart on the shingle','the sound of gravel rolling down the bank','the ringing of a bicycle bell','the scrape of a shovel','a loose rope knocking against a mast','the clatter of breakfast plates'];
const studies=['survey the line of washed-up seaweed','check the water stains on the posts','count the openings between the rocks','sketch the fresh channels across the mud','mark the new limit of the marram grass','copy the names of the boats','map the curve of the shingle bank','measure the high-water line','look for recent changes in the path','record the movement of the sand','note any signs of bank erosion','trace the course of the runoff'];
const notes=['We left a margin for the winter survey.','The oldest chart gave the area a different name.','A second visit at low tide might settle the matter.','A small correction to the map moved the line inland.','The view from the water put our sketch in doubt.','The measurements agreed with the pencil marks on the old chart.','The first sketch is still folded into the back of this volume.','We saved a copy for the school on the mainland.','I drew the outline once from memory and once from the photograph.','We agreed to keep both sets of figures for the next crew.'];
function entries(){
  let seed=53017;
  const pick=items=>items[(seed=(Math.imul(seed,48271)>>>0)%2147483647)%items.length];
  const unique=new Set();
  return headings.map((heading,i)=>{
    const paragraphs=[];
    const person=names[i],station=stations[i];
    let len=0;
    // Keep evidence in distant passages and away from both 30k structure excerpts.
    while(len<37750){
      const n=paragraphs.length;
      let line;
      if(i===1&&n===12) {
        line='The first Kestrel Relay entry concerns the outward boat. At Wren Pier, the dispatch code stamped on the departure slip was KX-417. The clerk read the dispatch code aloud as she handed me the slip. I copied it into the Kestrel Relay register at Wren Pier before the tide turned.';
      }else if(i===23&&n===15){
        line='The closing Kestrel Relay entry was made at Otter Reach. The object sealed in the night capsule was a violet glass key. I saw it through the clear lid as the keeper tied the cord around the neck of the capsule. We signed the Kestrel Relay ledger together at Otter Reach.';
      }else{
        const day=days[(i+n)%7];
        const bird=pick(birds),change=pick(weather),spot=pick(spots),find=pick(finds);
        const sound=pick(calls),work=pick(studies),note=pick(notes);
        const open=pick([
          day+' morning at '+station+'. '+change+' as we reached '+spot+'.',
          change+' on '+day+' afternoon. From '+spot+' we could see the whole of '+station+'.',
          'We spent most of '+day+' near '+spot+'. '+change+' just before lunch.',
          'The '+day+' watch began at '+spot+'. '+change+' as '+person+' opened the field case.',
          'On '+day+' we took the short route from '+station+' to '+spot+'. '+change+' while we unpacked.',
          'My sketch for '+day+' shows '+spot+' in the foreground. '+change+' a little later.'
        ]);
        const middle=pick([
          'I had expected to '+work+' alone, but '+person+' came along and found '+find+' close to the water.',
          person+' set out to '+work+'. While I waited I noticed '+find+' lying just above the spray line.',
          'We went there to '+work+'. Beside the remains of a wooden fence, '+person+' pointed out '+find+'.',
          'Our brief was to '+work+'. The most interesting thing in the foreground was '+find+', which I drew to scale.',
          'Our first photograph shows '+find+' in a hollow by the water. After that we had time to '+work+'.'
        ]);
        const close=pick([
          'I could hear '+sound+' as I watched '+bird+' over the water.',
          'We heard '+sound+' from across the inlet. I counted '+bird+' on the flats.',
          'The only movement I saw was that of '+bird+' in the distance. Then we heard '+sound+'.',
          'The soundtrack of our recording begins with '+sound+'. The first frame shows '+bird+' on the shore.',
          'We paused to watch '+bird+' at the water’s edge. Our conversation was briefly interrupted by '+sound+'.'
        ]);
        line=[open,middle,close,note].join(' ');
      }
      assert.ok(!unique.has(line));
      unique.add(line);
      len+=line.length+2;
      paragraphs.push(line);
    }
    return {heading,paragraphs};
  });
}
// This fixture has one plain h1 and plain p elements in each spine entry.
// Mirror just those two markers from the browser for database-only tests.
// The read-only audit pins the independent digest from the real EPUB parser.
export function extractedAlder(){
  return entries().map(({heading,paragraphs})=>
    '\ue01f\ue013'+[heading,...paragraphs].join('\n\n')+'\n\n').join('');
}
const xml='<?xml version="1.0" encoding="UTF-8"?>';
function page(label,body){
  return xml+'<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en"><head><title>'+label+'</title><style>body{margin:6%;line-height:1.55}p{margin:0 0 .85em}h1{color:#176057;font-size:1.6em}</style></head><body>'+body+'</body></html>';
}
export async function makeEpub(){
  const book=entries(),zip=new JSZip();
  const add=(name,contents,compression='DEFLATE')=>zip.file(name,contents,{createFolders:false,compression,date:new Date('2026-12-26T00:00:00Z')});
  add('mimetype','application/epub+zip','STORE');
  add('META-INF/container.xml',xml+'<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const manifest=[],spine=[],toc=[];
  for(const [i,{heading,paragraphs}] of book.entries()){
    const id='ch'+String(i+1).padStart(2,'0');
    manifest.push('<item id="'+id+'" href="'+id+'.xhtml" media-type="application/xhtml+xml"/>');
    spine.push('<itemref idref="'+id+'"/>');
    toc.push('<li><a href="'+id+'.xhtml">'+heading+'</a></li>');
    add('OEBPS/'+id+'.xhtml',page(heading,'<section epub:type="chapter"><h1>'+heading+'</h1>'+
      paragraphs.map(s=>'<p>'+s+'</p>').join('\n')+'</section>'));
  }
  add('OEBPS/nav.xhtml',page(title,'<nav epub:type="toc"><h1>'+title+'</h1><ol>'+toc.join('')+'</ol></nav>'));
  add('OEBPS/book.opf',xml+'<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">'+
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="uid">urn:uuid:8402c057-6342-4f4b-81a1-e7741ed22ad4</dc:identifier><dc:title>'+title+'</dc:title><dc:language>en</dc:language><dc:creator>Alder Coast Field Office</dc:creator><dc:description>Fictional survey entries for a long-document reading test.</dc:description><meta property="dcterms:modified">2026-12-26T00:00:00Z</meta></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>'+manifest.join('')+'</manifest><spine>'+spine.join('')+'</spine></package>');
  return zip.generateAsync({type:'nodebuffer',platform:'UNIX',compressionOptions:{level:8}});
}
if (process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const data=await makeEpub();
  if(process.argv[2]==='--write'){
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,data);
  }
  else assert.ok(data.equals(await readFile(file)),'Sample EPUB differs from generated fixture');
  console.log('PASS Alder Coast',headings.length,'chapters,',data.length,'bytes');
}

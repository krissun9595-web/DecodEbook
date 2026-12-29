// Build synthetic EPUB and PDF files, run the full client with all HTTP and sockets
// intercepted, and discard the files. No private book or remote account required.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import { text } from './fixture.mjs';

export async function syntheticBookImports(assets) {
  const dir=await mkdtemp(join(tmpdir(),'decodebook-offline-books-'));
  try {
    const file=join(dir,'Islands.epub');
    const zip=new JSZip();
    zip.file('mimetype','application/epub+zip',{compression:'STORE'});
    zip.file('META-INF/container.xml','<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
    const volumes=Array.from({length:4},(_,i)=>'islands'+(i+1));
    const manifest=volumes.map(v=>'<item id="'+v+'" href="'+v+'.xhtml" media-type="application/xhtml+xml"/>').join('');
    zip.file('book.opf','<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book">urn:local:islands</dc:identifier><dc:title>Island Archive</dc:title><dc:language>en</dc:language></metadata><manifest>'+
      manifest+'</manifest><spine>'+volumes.map(v=>'<itemref idref="'+v+'"/>').join('')+'</spine></package>');
    for(const v of volumes)zip.file(v+'.xhtml','<html xmlns="http://www.w3.org/1999/xhtml"><head><title>'+v+'</title></head><body><h1>'+v+'</h1>'+
      text.split('\n\n').map(p=>'<p>'+p.replace('&','&amp;')+'</p>').join('')+'</body></html>');
    await writeFile(file,await zip.generateAsync({type:'nodebuffer'}));
    const pdf=new jsPDF();
    pdf.setFontSize(12);
    for(const [i,block] of text.split('\n\n').entries()) {
      if(i)pdf.addPage();
      pdf.text(pdf.splitTextToSize(block.replace(/[^\x20-\x7e\n]/g,' '),165),20,25);
    }
    const pdfFile=join(dir,'Islands.pdf');
    await writeFile(pdfFile,Buffer.from(pdf.output('arraybuffer')));
    for (const path of [file,pdfFile]){
      console.log('Offline synthetic import',path.split('.').at(-1));
      execFileSync(process.execPath,['tests/chat-input-book.mjs','--book='+path,'--assets='+assets],{stdio:'inherit',timeout:180000});
    }
  } finally {await rm(dir,{recursive:true,force:true});}
}

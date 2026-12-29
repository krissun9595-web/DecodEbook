// Synthetic chapter boundaries, no user files.
const locations=['Garden','Harbor','Ridge','Valley','Farm','Meadow','Bridge','Tower','Lake','Station'];
export const headings=Array.from({length:82},(_,i)=>
  'Chapter '+(i+1)+': The '+locations[i%10]+' at Lantern Point '+(1000+i));
export const source='A Field Guide to Lantern Point\nBy Robin Lake\n\n'+headings.map((heading,i)=>heading+'\n\n'+
  Array.from({length:9},(_,j)=>'At the '+locations[i%10].toLowerCase()+' the surveyor found '+(i+20+j)+
    ' wooden markers. The group mapped the trail and noted the position of the '+locations[(i+j+1)%10].toLowerCase()+
    ' before leaving for the next stop.').join(' ')).join('\n\n');

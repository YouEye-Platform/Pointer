import ts from 'typescript';
import {readFileSync, readdirSync} from 'node:fs';
import {resolve} from 'node:path';
const root=resolve(import.meta.dirname,'..');
const locales=['en','ru','es','de','fr'];
const read=locale=>JSON.parse(readFileSync(resolve(root,'src/messages',`${locale}.json`),'utf8'));
const english=read('en');
// "{count, plural, one {# day} other {# days}}": the argument's name and the forms it lists.
function plurals(text){
  const blocks=[];
  for(const head of text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*),\s*plural,/g)){
    let at=head.index+head[0].length;const forms=[];
    for(let form;(form=/^\s*(=\d+|[a-z]+)\s*\{/.exec(text.slice(at)));){
      let end=at+form[0].length,depth=1;
      for(;end<text.length&&depth;end++)depth+=text[end]==='{'?1:text[end]==='}'?-1:0;
      if(depth)return null;
      forms.push(form[1]);at=end;
    }
    if(!/^\s*\}/.test(text.slice(at)))return null;
    blocks.push({name:head[1],forms});
  }
  return blocks;
}
const placeholders=text=>[...new Set([...text.matchAll(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)].map(match=>match[1]).concat((plurals(text)??[]).map(block=>block.name)))].sort();
for(const locale of locales){
  new Intl.NumberFormat(locale);
  const categories=new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
  const messages=read(locale);
  if(JSON.stringify(Object.keys(messages).sort())!==JSON.stringify(Object.keys(english).sort()))throw new Error(`Catalogue keys differ: ${locale}`);
  for(const [key,text]of Object.entries(messages)){
    if(typeof text!=='string'||!text.trim())throw new Error(`Empty message: ${locale}:${key}`);
    const blocks=plurals(text);
    if(!blocks)throw new Error(`Malformed plural: ${locale}:${key}`);
    if(JSON.stringify(placeholders(text))!==JSON.stringify(placeholders(english[key])))throw new Error(`Placeholder mismatch: ${locale}:${key}`);
    // Every form the language has, and no form it lacks: a count always finds its own words.
    for(const block of blocks){
      const missing=categories.filter(category=>!block.forms.includes(category));
      const unknown=block.forms.filter(form=>!form.startsWith('=')&&!categories.includes(form));
      if(missing.length||unknown.length)throw new Error(`Plural forms: ${locale}:${key} {${block.name}} needs ${categories.join(', ')}${unknown.length?`, not ${unknown.join(', ')}`:''}`);
    }
  }
}
function files(dir){return readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(resolve(dir,entry.name)):/\.tsx?$/.test(entry.name)?[resolve(dir,entry.name)]:[])}
function literalKeys(node) {
 if(!node)return [];
 if(ts.isStringLiteralLike(node))return [node.text];
 if(ts.isConditionalExpression(node))return [...literalKeys(node.whenTrue),...literalKeys(node.whenFalse)];
 return [];
}
// Literal catalogue keys, including conditional messages and navigation labels, must exist.
for(const file of files(resolve(root,'src'))){
 const ast=ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,file.endsWith('.tsx')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
 if(ast.parseDiagnostics.length)throw new Error(`Invalid source ${file}: ${ts.flattenDiagnosticMessageText(ast.parseDiagnostics[0].messageText,' ')}`);
 function visit(node){
  if(ts.isCallExpression(node)&&node.expression.getText(ast)==='translateInterface') {
   for(const key of literalKeys(node.arguments[0]))if(!(key in english))throw new Error(`Missing message ${file}: ${key}`);
  }
  if(ts.isVariableDeclaration(node)&&node.name.getText(ast)==='NAV'&&node.initializer){
   for(const match of node.initializer.getText(ast).matchAll(/label:\s*"([^"]+)"/g))if(!(match[1]in english))throw new Error(`Missing navigation message: ${match[1]}`);
  }
  ts.forEachChild(node,visit);
 }visit(ast);
}
console.log(`Validated ${locales.length} Pointer catalogues, ${Object.keys(english).length} messages and placeholders.`);

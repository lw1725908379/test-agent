// Type-check staged patches against the unchanged product checkout. Android
// Java compilation and the actual Hybrid build remain product-side checks.
const fs = require('node:fs');
const path = require('node:path');

const [productArg, kind = 'combined'] = process.argv.slice(2);
if (!productArg || !['story','combined'].includes(kind)) throw Error('usage: node typecheck-product-proposal.cjs <product-root> [story|combined]');
const root=path.resolve(productArg,'game');
const stage=path.resolve(__dirname,`../.reports/${kind === 'combined' ? 'combined' : 'story'}-product-source/game`);
const ts=require(path.join(root,'node_modules/typescript'));
const patched=['src/net/client.ts','src/ui-overlay/originalUiApp.ts'];
if(kind==='combined') patched.push('src/render/inputMobile.ts');
const cfg=ts.readConfigFile(path.join(root,'tsconfig.json'),ts.sys.readFile);
if(cfg.error) throw Error('product tsconfig unavailable');
const {options}=ts.parseJsonConfigFileContent(cfg.config,ts.sys,root);
options.incremental=false;
options.typeRoots=[path.join(root,'node_modules/@types'),path.join(root,'node_modules')];
const envFiles=fs.readdirSync(path.join(root,'src')).filter(n=>n.endsWith('.d.ts')).map(n=>path.join(root,'src',n));
/**
 * Compile the patched files with a host that can swap in staged sources.
 * useStage=false gives the product baseline; true swaps only the listed files.
 * @returns diagnostic tuples of relative path, TS code and message.
 * @throws Error('staged source unavailable') when a patched path cannot be read.
 */
function inspect(useStage) {
  const host=ts.createCompilerHost(options);
  const read=host.readFile;
  // Redirect only patched paths to staged content; all others read the product tree.
  host.readFile=name=>{
    const rel=path.relative(root,name).replaceAll('\\','/');
    return useStage && patched.includes(rel) ? fs.readFileSync(path.join(stage,rel),'utf8') : read(name);
  };
  const paths=patched.map(n=>path.join(root,n));
  const program=ts.createProgram([...paths,...envFiles],options,host);
  return paths.flatMap(file=>{
    const src=program.getSourceFile(file);
    if(!src) throw Error('staged source unavailable');
    return [...program.getSyntacticDiagnostics(src),...program.getSemanticDiagnostics(src)].map(d=>
      [path.relative(root,file),d.code,ts.flattenDiagnosticMessageText(d.messageText,' ')]);
  });
}
const base=inspect(false), changed=inspect(true);
const added=changed.filter(d=>!base.some(b=>JSON.stringify(b)===JSON.stringify(d)));
console.log(JSON.stringify({kind,baseline:base.length,patched:changed.length,added}));
if(added.length) process.exitCode=1;

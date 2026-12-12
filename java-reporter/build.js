// Compiles the reporter into resources/java/testelligent-reporter.jar. Needs a JDK (9 or later) and, the first time, the network.
// The jar is kept in the repository, so this is only needed after changing the Java code.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

// Old versions on purpose: what compiles against them works with newer ones.
const libraries = [
  'org/junit/platform/junit-platform-launcher/1.3.2/junit-platform-launcher-1.3.2.jar',
  'org/junit/platform/junit-platform-engine/1.3.2/junit-platform-engine-1.3.2.jar',
  'org/junit/platform/junit-platform-commons/1.3.2/junit-platform-commons-1.3.2.jar',
  'org/apiguardian/apiguardian-api/1.0.0/apiguardian-api-1.0.0.jar',
  'org/testng/testng/6.14.3/testng-6.14.3.jar',
  'io/cucumber/cucumber-plugin/6.11.0/cucumber-plugin-6.11.0.jar',
];

async function main() {
  const lib = path.join(__dirname, 'lib');
  const out = path.join(__dirname, 'classes');
  fs.mkdirSync(lib, { recursive: true });
  for (const l of libraries) {
    const file = path.join(lib, path.basename(l));
    if (fs.existsSync(file)) continue;
    const r = await fetch(`https://repo1.maven.org/maven2/${l}`);
    if (!r.ok) throw new Error(`${l}: ${r.status}`);
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  fs.mkdirSync(path.join(out, 'META-INF', 'services'), { recursive: true });
  for (const f of fs.readdirSync(path.join(__dirname, 'services'))) fs.copyFileSync(path.join(__dirname, 'services', f), path.join(out, 'META-INF', 'services', f));
  const src = path.join(__dirname, 'src', 'testelligent');
  const run = (command, args) => execFileSync(command, args, { stdio: 'inherit' });
  run('javac', ['--release', '8', '-nowarn', '-Xlint:-options', '-cp', libraries.map(l => path.join(lib, path.basename(l))).join(path.delimiter), '-d', out, ...fs.readdirSync(src).sort().map(f => path.join(src, f))]);
  const jar = path.join(__dirname, '..', 'resources', 'java', 'testelligent-reporter.jar');
  // A fixed date keeps the jar the same when the code is.
  run('jar', ['--create', '--no-manifest', '--file', jar, ...(Number(execFileSync('jar', ['--version']).toString().match(/\d+/)[0]) >= 17 ? ['--date=2020-01-01T00:00:00Z'] : []), '-C', out, '.']);
  console.log(`${path.relative(process.cwd(), jar)}: ${fs.statSync(jar).size} bytes`);
}
main().catch(e => { console.error(e); process.exit(1); });

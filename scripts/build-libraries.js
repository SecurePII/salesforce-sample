'use strict';

// Builds the SecureCall library files that are committed to this repository, from the exact
// package versions pinned in package.json, so that no build step is needed to deploy the sample.
//
//   node scripts/build-libraries.js          write the files
//   node scripts/build-libraries.js --check  rebuild in memory and compare with the committed
//                                            files; exits with 1 if they differ
//
// Outputs:
//   SecureCallEmbedClientAPI.js    @securecall/client-api bundled as a browser global
//   SecureCallEmbed/dist/          @securecall/client-component, without source maps
//
// Source maps are left out: they embed the component's full original source, which a deployed
// static resource has no use for. The "sourceMappingURL" comment is removed from each script so
// the browser does not look for a map that is not there.

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const STATIC_RESOURCES = path.join(ROOT, 'force-app', 'main', 'default', 'staticresources');
const CLIENT_API_SOURCE = path.join(ROOT, 'node_modules', '@securecall', 'client-api', 'dist', 'index.mjs');
const CLIENT_COMPONENT_SOURCE = path.join(
    ROOT,
    'node_modules',
    '@securecall',
    'client-component',
    'dist',
    'client-component'
);
const CLIENT_API_TARGET = path.join(STATIC_RESOURCES, 'SecureCallEmbedClientAPI.js');
const CLIENT_COMPONENT_TARGET = path.join(STATIC_RESOURCES, 'SecureCallEmbed', 'dist', 'client-component');

const SOURCE_MAP_COMMENT = /^\/\/# sourceMappingURL=.*$/gm;

function stripSourceMapComment(text) {
    return text.replace(SOURCE_MAP_COMMENT, '').replace(/\s+$/, '\n');
}

// esbuild bundles @securecall/client-api as a named export, so the IIFE assigns the module namespace
// object to the global name rather than the class itself. The footer assigns the class instead, which
// is what the component expects. The footer can go if the package ever ships a browser global build.
function buildClientApi() {
    const result = esbuild.buildSync({
        entryPoints: [CLIENT_API_SOURCE],
        bundle: true,
        format: 'iife',
        globalName: 'SecureCallClientAPI',
        footer: { js: 'window.SecureCallClientAPI = SecureCallClientAPI.SecureCallClientAPI;' },
        outfile: 'SecureCallEmbedClientAPI.js',
        write: false
    });
    return Buffer.from(result.outputFiles[0].contents);
}

function collectClientComponent(directory, prefix, files) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const source = path.join(directory, entry.name);
        const name = path.posix.join(prefix, entry.name);
        if (entry.isDirectory()) {
            collectClientComponent(source, name, files);
        } else if (entry.name.endsWith('.map')) {
            continue;
        } else if (entry.name.endsWith('.js')) {
            files.set(name, Buffer.from(stripSourceMapComment(fs.readFileSync(source, 'utf8'))));
        } else {
            files.set(name, fs.readFileSync(source));
        }
    }
    return files;
}

// Every expected output, keyed by its path relative to the repository root (with forward slashes).
function expectedFiles() {
    const files = new Map();
    files.set(path.relative(ROOT, CLIENT_API_TARGET).split(path.sep).join('/'), buildClientApi());
    const componentPrefix = path.relative(ROOT, CLIENT_COMPONENT_TARGET).split(path.sep).join('/');
    for (const [name, contents] of collectClientComponent(CLIENT_COMPONENT_SOURCE, '', new Map())) {
        files.set(path.posix.join(componentPrefix, name), contents);
    }
    return files;
}

function listCommitted(directory, prefix, found) {
    if (!fs.existsSync(directory)) return found;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const name = path.posix.join(prefix, entry.name);
        if (entry.isDirectory()) {
            listCommitted(path.join(directory, entry.name), name, found);
        } else {
            found.add(name);
        }
    }
    return found;
}

function write(files) {
    fs.rmSync(path.dirname(CLIENT_COMPONENT_TARGET), { recursive: true, force: true });
    for (const [relative, contents] of files) {
        const target = path.join(ROOT, relative);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, contents);
    }
    console.log(`Wrote ${files.size} files.`);
}

function check(files) {
    const problems = [];
    for (const [relative, contents] of files) {
        const target = path.join(ROOT, relative);
        if (!fs.existsSync(target)) {
            problems.push(`missing: ${relative}`);
        } else if (!fs.readFileSync(target).equals(contents)) {
            problems.push(`differs: ${relative}`);
        }
    }
    const componentPrefix = path.relative(ROOT, path.dirname(CLIENT_COMPONENT_TARGET)).split(path.sep).join('/');
    for (const relative of listCommitted(path.dirname(CLIENT_COMPONENT_TARGET), componentPrefix, new Set())) {
        if (!files.has(relative)) problems.push(`unexpected: ${relative}`);
    }
    if (problems.length) {
        console.error('Committed library files do not match the pinned npm packages:');
        problems.forEach((problem) => console.error(`  ${problem}`));
        console.error('Run "npm run build" and commit the result.');
        process.exitCode = 1;
    } else {
        console.log(`All ${files.size} library files match the pinned npm packages.`);
    }
}

if (require.main === module) {
    const files = expectedFiles();
    if (process.argv.includes('--check')) {
        check(files);
    } else {
        write(files);
    }
}

module.exports = { stripSourceMapComment };

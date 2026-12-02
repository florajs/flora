'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const nullLogger = require('abstract-logging');
const { ImplementationError } = require('@florajs/errors');

const configLoader = require('../lib/config-loader');

const log = nullLogger;
log.child = () => log;

// mock Api instance
const api = { log };

function parseXml(/* file */) {
    // fake parser for tests
    return Promise.resolve('xml config');
}

const originalCwd = process.cwd();
let fsTreeDir = null;

/**
 * Write a directory tree ({ name: { ... } } for directories, { name: 'content' } for files)
 * to a fresh temporary directory and make it the working directory (instead of mock-fs,
 * which patches Node.js internals and does not work with Node.js 26).
 */
async function createFsTree(tree) {
    async function write(dir, node) {
        for (const [name, content] of Object.entries(node)) {
            const target = path.join(dir, name);
            if (typeof content === 'string') {
                await fs.promises.writeFile(target, content);
            } else {
                await fs.promises.mkdir(target);
                await write(target, content);
            }
        }
    }

    fsTreeDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'flora-config-loader-'));
    await write(fsTreeDir, tree);
    process.chdir(fsTreeDir);
}

describe('config-loader', () => {
    it('should issue an error if config directory does not exist', async () => {
        const directory = path.resolve('nonexistent-directory');

        await assert.rejects(
            configLoader(api, { directory }),
            new ImplementationError(`Cannot access config directory "${directory}"`)
        );
    });

    it('should read configs from directories', async () => {
        await createFsTree({
            config: {
                resource1: { 'config.xml': '' },
                resource2: { 'config.xml': '' }
            }
        });

        const cfg = {
            parsers: { xml: parseXml }
        };

        const configs = await configLoader(api, cfg);

        assert.deepEqual(configs, {
            resource1: { config: 'xml config' },
            resource2: { config: 'xml config' }
        });
    });

    it('should read configs recursively', async () => {
        await createFsTree({
            config: {
                groupfolder1: {
                    resource: {
                        'config.xml': ''
                    }
                },
                groupfolder2: {
                    groupfolder3: {
                        resource: {
                            'config.xml': ''
                        }
                    }
                },
                subDirectory3: {} // omit in result
            }
        });

        const cfg = {
            parsers: { xml: parseXml }
        };

        const configs = await configLoader(api, cfg);

        assert.deepEqual(configs, {
            'groupfolder1/resource': { config: 'xml config' },
            'groupfolder2/groupfolder3/resource': { config: 'xml config' }
        });
    });

    it('should strip path to config directory from resource', async () => {
        await createFsTree({
            configs: {
                are: {
                    stored: {
                        in: {
                            deep: {
                                directory: {
                                    structure: {
                                        resource1: { 'config.xml': '' },
                                        resource2: { 'config.xml': '' }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        const cfg = {
            directory: 'configs/are/stored/in/deep/directory/structure',
            parsers: { xml: parseXml }
        };

        const configs = await configLoader(api, cfg);

        assert.deepEqual(configs, {
            resource1: { config: 'xml config' },
            resource2: { config: 'xml config' }
        });
    });

    it('should strip path also for relative paths', async () => {
        await createFsTree({
            configs: {
                'relative-path': {
                    resource1: { 'config.xml': '' }
                }
            }
        });

        const cfg = {
            directory: 'configs/relative-path/../relative-path',
            parsers: { xml: parseXml }
        };

        const configs = await configLoader(api, cfg);

        assert.deepEqual(configs, {
            resource1: { config: 'xml config' }
        });
    });

    it('should issue an error if no parser is found for a file extension extension', async () => {
        await createFsTree({
            config: {
                resource1: { 'config.xml': '' },
                resource2: { 'config.json': '' }
            }
        });

        const cfg = {
            parsers: { xml: parseXml }
        };

        await assert.rejects(configLoader(api, cfg), new ImplementationError('No "json" config parser registered'));
    });

    it('should register additional loaders', async () => {
        await createFsTree({
            config: {
                resource1: { 'config.xml': '' },
                resource2: { 'config.json': '' }
            }
        });

        const cfg = {
            parsers: {
                xml: parseXml,
                json: () => Promise.resolve('json config')
            }
        };

        const configs = await configLoader(api, cfg);

        assert.deepEqual(configs, {
            resource1: { config: 'xml config' },
            resource2: { config: 'json config' }
        });
    });

    it('should ignore all other but config files', async () => {
        await createFsTree({
            config: {
                groupfolder1: {
                    resource: { 'config.xml': '' }
                },
                groupfolder2: {
                    groupfolder3: {
                        'readme.txt': '',
                        resource: { 'config.xml': '' }
                    }
                },
                subDirectory3: {
                    // omit in result
                    'file.doc': ''
                }
            }
        });

        const cfg = {
            parsers: { xml: parseXml }
        };

        const configs = await configLoader(api, cfg);

        assert.deepEqual(configs, {
            'groupfolder1/resource': { config: 'xml config' },
            'groupfolder2/groupfolder3/resource': { config: 'xml config' }
        });
    });

    it('should load our example resources (integration)', async () => {
        const cfg = {
                directory: __dirname + '/fixtures/resources',
                parsers: { xml: require('../lib/xml-reader') }
            },
            resourcesLoaded = require(__dirname + '/fixtures/resources-loaded.json');

        const configs = await configLoader(api, cfg);

        // for manually generating fixture:
        //console.log(JSON.stringify(configs, null, 4));
        assert.deepEqual(configs, resourcesLoaded);
    });

    describe('loading resources from TypeScript (.ts) index files', () => {
        let tmpDir;

        afterEach(async () => {
            await fs.promises.rm(tmpDir, { recursive: true, force: true });
        });

        async function createTmpResourceDir(instanceFileName, instanceFileContent) {
            const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'flora-config-loader-'));
            await fs.promises.mkdir(path.join(dir, 'resource1'));
            await fs.promises.writeFile(path.join(dir, 'resource1', instanceFileName), instanceFileContent);
            return dir;
        }

        it('should load a resource from an index.ts file', async () => {
            tmpDir = await createTmpResourceDir(
                'index.ts',
                "export default (api: unknown) => ({ language: 'typescript' });"
            );

            const configs = await configLoader(api, { directory: tmpDir });
            assert.deepEqual(configs.resource1.instance, { language: 'typescript' });
        });

        it('should issue an error if the ESM default export is not a function', async () => {
            tmpDir = await createTmpResourceDir('index.ts', "export default 'not-a-function';");

            await assert.rejects(configLoader(api, { directory: tmpDir }), (err) => {
                assert.equal(err.name, 'ImplementationError');
                assert.ok(err.message.startsWith('Resource does not export a function: '));
                assert.ok(err.message.endsWith('resource1/index.ts'));
                return true;
            });
        });
    });

    afterEach(async () => {
        process.chdir(originalCwd);
        if (fsTreeDir) await fs.promises.rm(fsTreeDir, { recursive: true, force: true });
        fsTreeDir = null;
    });
});

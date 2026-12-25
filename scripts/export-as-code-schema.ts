/**
 * Exports the as-code JSON schemas with a version + sha256 fingerprint.
 *
 * The fingerprint is the contract between this repo and downstream consumers
 * (eg. the `lightdash-content-kit` asset repo): a mismatch means the consumer
 * must upgrade before uploading content generated against a newer schema.
 *
 * Usage:
 *   pnpm export-as-code-schema                  # write schema/ dir + manifest
 *   pnpm export-as-code-schema --check          # verify an existing export matches
 *
 * Output (by default `./as-code-schema/`):
 *   chart-as-code-1.0.json
 *   dashboard-as-code-1.0.json
 *   manifest.json  { version, exportedAt, files: { name: sha256 } }
 */
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';

const SCHEMA_FILES = [
    'chart-as-code-1.0.json',
    'dashboard-as-code-1.0.json',
] as const;

const SCHEMA_SOURCE_DIR = path.join(
    __dirname,
    '..',
    'packages',
    'common',
    'src',
    'schemas',
    'json',
);

const OUTPUT_DIR = path.join(__dirname, '..', 'as-code-schema');

type Manifest = {
    version: string;
    exportedAt: string;
    files: Record<string, string>;
};

const sha256 = (content: string) =>
    createHash('sha256').update(content).digest('hex');

const readCliVersion = async (): Promise<string> => {
    const cliPackageJson = await fs.readFile(
        path.join(__dirname, '..', 'packages', 'cli', 'package.json'),
        'utf-8',
    );
    return JSON.parse(cliPackageJson).version;
};

const buildManifest = async (): Promise<{ manifest: Manifest; files: Record<string, string> }> => {
    const files: Record<string, string> = {};
    for (const file of SCHEMA_FILES) {
        const content = await fs.readFile(
            path.join(SCHEMA_SOURCE_DIR, file),
            'utf-8',
        );
        files[file] = sha256(content);
    }

    return {
        manifest: {
            version: await readCliVersion(),
            exportedAt: new Date().toISOString(),
            files,
        },
        files,
    };
};

const main = async (): Promise<void> => {
    const checkOnly = process.argv.includes('--check');
    const { manifest, files } = await buildManifest();

    const manifestPath = path.join(OUTPUT_DIR, 'manifest.json');

    if (checkOnly) {
        const existing = JSON.parse(
            await fs.readFile(manifestPath, 'utf-8'),
        ) as Manifest;
        const mismatches = SCHEMA_FILES.filter(
            (file) => existing.files[file] !== files[file],
        );
        if (mismatches.length > 0) {
            console.error(
                `Schema fingerprint mismatch for: ${mismatches.join(
                    ', ',
                )}. Re-run "pnpm export-as-code-schema" and upgrade downstream consumers.`,
            );
            process.exit(1);
        }
        console.info('As-code schema fingerprints match.');
        return;
    }

    await fs.mkdir(OUTPUT_DIR, { recursive: true });
    for (const file of SCHEMA_FILES) {
        const content = await fs.readFile(
            path.join(SCHEMA_SOURCE_DIR, file),
            'utf-8',
        );
        await fs.writeFile(path.join(OUTPUT_DIR, file), content);
    }
    await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 4));

    console.info(`Exported as-code schemas to ${OUTPUT_DIR}`);
    console.info(JSON.stringify(manifest.files, null, 4));
};

main().catch((error) => {
    console.error(error);
    process.exit(1);
});

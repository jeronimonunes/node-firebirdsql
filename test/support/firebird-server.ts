import {GenericContainer, getContainerRuntimeClient, StartedTestContainer, Wait} from 'testcontainers';

export type FirebirdVersion = '2.5' | '5';

export interface FirebirdServer {
    host: string;
    port: number;
    containerId: string;
}

declare global {
    /** Version used by the Jest project that is running the tests. */
    var firebirdVersion: FirebirdVersion;
    // Shared between the global setups and the teardown, which run in the same context
    var startedFirebirdContainers: StartedTestContainer[] | undefined;
}

export const FIREBIRD_USER = 'SYSDBA';
export const FIREBIRD_PASSWORD = 'masterkey';

const START_SCRIPT_PATH = '/start-firebird.sh';
const SETUP_FINISHED_PATH = '/tmp/image-setup-finished';
// The image runs a temporary server while it sets the password, which must not be taken as ready
const FIREBIRD_2_5_START_SCRIPT = `touch ${SETUP_FINISHED_PATH}\nexec /usr/local/firebird/bin/fbguard\n`;

const IMAGES = {
    '2.5': {
        name: 'jacobalberty/firebird:2.5-ss',
        binaries: '/usr/local/firebird/bin',
        environment: { ISC_PASSWORD: FIREBIRD_PASSWORD },
        command: ['sh', START_SCRIPT_PATH],
        isSetupFinished: `test -f ${SETUP_FINISHED_PATH}`,
    },
    '5': {
        name: 'firebirdsql/firebird:5',
        binaries: '/opt/firebird/bin',
        environment: { FIREBIRD_ROOT_PASSWORD: FIREBIRD_PASSWORD, FIREBIRD_USE_LEGACY_AUTH: 'true' },
        command: ['firebird'],
        isSetupFinished: 'true',
    },
};

function addressVariable(version: FirebirdVersion) {
    return `TEST_FIREBIRD_${version.replace('.', '_')}`;
}

export async function startFirebird(version: FirebirdVersion) {
    const image = IMAGES[version];
    const createProbeDatabase = `echo "CREATE DATABASE '127.0.0.1:/tmp/probe.fdb' USER '${FIREBIRD_USER}' PASSWORD '${FIREBIRD_PASSWORD}';"`;

    const container = await new GenericContainer(image.name)
            .withEnvironment(image.environment)
            .withExposedPorts(3050)
            .withCopyContentToContainer([{ content: FIREBIRD_2_5_START_SCRIPT, target: START_SCRIPT_PATH }])
            .withCommand(image.command)
            .withWaitStrategy(Wait.forSuccessfulCommand(
                    `${image.isSetupFinished} && ${createProbeDatabase} | ${image.binaries}/isql -q -bail`))
            .withStartupTimeout(120_000)
            .start();

    (globalThis.startedFirebirdContainers ??= []).push(container);

    const server: FirebirdServer = {
        host: container.getHost(),
        port: container.getMappedPort(3050),
        containerId: container.getId(),
    };
    process.env[addressVariable(version)] = JSON.stringify(server);
}

export async function stopFirebirdServers() {
    await Promise.all((globalThis.startedFirebirdContainers ?? []).map((container) => container.stop()));
}

/** Server of the Jest project that is running the tests. */
export function getFirebirdServer(): FirebirdServer {
    const address = process.env[addressVariable(firebirdVersion)];
    if (!address) throw new Error(`Firebird ${firebirdVersion} was not started`);
    return JSON.parse(address);
}

/** Runs a Firebird tool, such as gfix, inside the server's container. */
export async function runServerTool(tool: string, args: string[]) {
    const client = await getContainerRuntimeClient();
    const command = [
        `${IMAGES[firebirdVersion].binaries}/${tool}`, '-user', FIREBIRD_USER, '-password', FIREBIRD_PASSWORD, ...args,
    ];
    const result = await client.container.exec(client.container.getById(getFirebirdServer().containerId), command);
    if (result.exitCode !== 0) throw new Error(`${tool} failed:\n${result.output}`);
}

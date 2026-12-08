#!/usr/bin/env node
/**
 * CLI 协议（设计文档 §6.3）：一次进程、一份请求、一份响应。
 *   stdin 全部 JSON → render() → stdout 写单个 JSON（无多余输出）
 *   退出码：0 协议成功（图表级错误在 charts[].error）/ 2 请求不合法 / 5 渲染器内部错误
 *   协议级错误在 stderr 写一行 JSON：{"error":{"code","message","details"?}}
 *   `--version`：stdout 打印渲染器版本信息（等价于响应里的 renderer）
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
    parseRenderRequest,
    validateRenderResponse,
    RequestValidationError,
    type ProtocolError,
} from './contract';
import { renderRequest } from './render';
import { RENDERER_INFO } from './version';

export const EXIT_OK = 0;
export const EXIT_INVALID_REQUEST = 2;
export const EXIT_INTERNAL = 5;

const readStdin = async (): Promise<string> => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf8');
};

export class ProtocolFailure extends Error {
    readonly exitCode: number;

    constructor(exitCode: number, error: ProtocolError['error']) {
        super(error.message);
        this.name = 'ProtocolFailure';
        this.exitCode = exitCode;
    }
}

/** 写一行协议级错误到 stderr 并设置退出码（随后抛出以终止主流程） */
export const protocolError = (code: number, error: ProtocolError['error']): never => {
    process.stderr.write(`${JSON.stringify({ error })}\n`);
    process.exitCode = code;
    throw new ProtocolFailure(code, error);
};

export const main = async (): Promise<number> => {
    const input = await readStdin();
    if (input.trim() === '') {
        protocolError(EXIT_INVALID_REQUEST, {
            code: 'INVALID_REQUEST',
            message: 'stdin 为空，期望 RenderRequest JSON',
        });
    }

    let json: unknown;
    try {
        json = JSON.parse(input);
    } catch (error) {
        protocolError(EXIT_INVALID_REQUEST, {
            code: 'INVALID_JSON',
            message: `stdin 不是合法 JSON: ${error instanceof Error ? error.message : String(error)}`,
        });
    }

    let request;
    try {
        request = parseRenderRequest(json);
    } catch (error) {
        if (error instanceof RequestValidationError) {
            protocolError(EXIT_INVALID_REQUEST, {
                code: 'INVALID_REQUEST',
                message: error.message,
                details: error.details,
            });
        }
        throw error;
    }

    const response = renderRequest(request);

    // 响应自检：不合法说明渲染器自身有 bug → 5
    const invalid = validateRenderResponse(response);
    if (invalid) {
        protocolError(EXIT_INTERNAL, {
            code: 'INTERNAL_ERROR',
            message: '渲染器产出了不符合契约的响应',
            details: invalid,
        });
    }

    process.stdout.write(JSON.stringify(response));
    return EXIT_OK;
};

const isDirectRun = (): boolean => {
    const argv1 = process.argv[1];
    if (!argv1) return false;
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url));
    } catch {
        return false;
    }
};

if (isDirectRun()) {
    if (process.argv.includes('--version')) {
        process.stdout.write(`${JSON.stringify(RENDERER_INFO)}\n`);
    } else {
        main()
            .then((code) => {
                process.exitCode = code;
            })
            .catch((error: unknown) => {
                if (error instanceof ProtocolFailure) {
                    process.exitCode = error.exitCode;
                    return;
                }
                const message = error instanceof Error ? error.message : String(error);
                process.stderr.write(
                    `${JSON.stringify({ error: { code: 'INTERNAL_ERROR', message } })}\n`,
                );
                process.exitCode = EXIT_INTERNAL;
            });
    }
}

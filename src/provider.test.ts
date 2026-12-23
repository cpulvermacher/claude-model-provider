import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import type { Anthropic, AnthropicClient } from './client';
import { ChatModelProvider } from './provider';

const model: vscode.LanguageModelChatInformation = {
    id: 'claude-test-1-0',
    name: 'Claude Test',
    family: 'claude',
    version: '1.0',
    maxInputTokens: 1000,
    maxOutputTokens: 64000,
    capabilities: { toolCalling: true, imageInput: true },
};

const token: vscode.CancellationToken = {
    isCancellationRequested: false,
    onCancellationRequested: () => ({ dispose: () => {} }),
};

const messages = [
    {
        role: vscode.LanguageModelChatMessageRole.User,
        content: [new vscode.LanguageModelTextPart('hello')],
        name: undefined,
    },
] as unknown as vscode.LanguageModelChatRequestMessage[];

/** records the request params passed to `messages.stream()` */
const streamSpy = vi.fn();

/** a provider whose stream emits `texts` and then settles on `message` */
function createProvider(message: Partial<Anthropic.Message>, texts: string[]) {
    const stream = {
        on: (event: string, listener: (text: string) => void) => {
            if (event === 'text') {
                for (const text of texts) {
                    listener(text);
                }
            }
            return stream;
        },
        finalMessage: async () => message,
        abort: () => {},
    };
    const anthropic = {
        messages: { stream: streamSpy.mockReturnValue(stream) },
    } as unknown as AnthropicClient;
    return new ChatModelProvider(anthropic, [model]);
}

function respond(
    provider: ChatModelProvider,
    options: Partial<vscode.ProvideLanguageModelChatResponseOptions> = {},
    requestMessages = messages
) {
    const progress = { report: vi.fn() };
    const response = provider.provideLanguageModelChatResponse(
        model,
        requestMessages,
        options as vscode.ProvideLanguageModelChatResponseOptions,
        progress,
        token
    );
    return { response, progress };
}

describe('provideLanguageModelChatResponse', () => {
    it('reports streamed text for a normal response', async () => {
        const provider = createProvider(
            { stop_reason: 'end_turn', stop_details: null, content: [] },
            ['Hi']
        );
        const { response, progress } = respond(provider);

        await expect(response).resolves.toBeUndefined();
        expect(progress.report).toHaveBeenCalledWith(
            new vscode.LanguageModelTextPart('Hi')
        );
    });

    it('appends a marker when the output limit is hit', async () => {
        const provider = createProvider(
            { stop_reason: 'max_tokens', stop_details: null, content: [] },
            ['truncated']
        );
        const { response, progress } = respond(provider);

        await expect(response).resolves.toBeUndefined();
        expect(progress.report.mock.calls).toEqual([
            [new vscode.LanguageModelTextPart('truncated')],
            [
                new vscode.LanguageModelTextPart(
                    '\n\n[Response truncated: reached the ' +
                        '64000-token output limit.]'
                ),
            ],
        ]);
    });

    it('throws with the category and explanation on a refusal', async () => {
        const provider = createProvider(
            {
                stop_reason: 'refusal',
                stop_details: {
                    type: 'refusal',
                    category: 'reasoning_extraction',
                    explanation: 'Blocked.',
                },
                content: [],
            },
            []
        );
        const { response } = respond(provider);

        await expect(response).rejects.toThrow(
            'Claude Test declined the request ' +
                '(category: reasoning_extraction). Blocked.'
        );
    });

    it('keeps partial text and still throws on a mid-stream refusal', async () => {
        const provider = createProvider(
            {
                stop_reason: 'refusal',
                stop_details: null,
                content: [],
            },
            ['partial']
        );
        const { response, progress } = respond(provider);

        await expect(response).rejects.toThrow('(category: unknown)');
        expect(progress.report).toHaveBeenCalledWith(
            new vscode.LanguageModelTextPart('partial')
        );
    });

    it.each([
        ['Required', expect.stringContaining('must call at least one')],
        ['Auto', undefined],
    ] as const)('never forces tool use in %s mode', async (mode, system) => {
        const provider = createProvider(
            { stop_reason: 'end_turn', stop_details: null, content: [] },
            []
        );
        await respond(provider, {
            toolMode: vscode.LanguageModelChatToolMode[mode],
            tools: [{ name: 'search', description: 'Search', inputSchema: {} }],
        }).response;

        const params = streamSpy.mock.lastCall?.[0];
        expect(params.tool_choice).toEqual({ type: 'auto' });
        expect(params.system).toEqual(system);
    });

    it('reports tool calls', async () => {
        const provider = createProvider(
            {
                stop_reason: 'tool_use',
                content: [
                    {
                        type: 'tool_use',
                        id: 'call-1',
                        name: 'search',
                        input: { query: 'cats' },
                        caller: { type: 'direct' },
                    },
                ],
            },
            []
        );
        const { response, progress } = respond(provider);

        await response;
        expect(progress.report.mock.calls).toEqual([
            [
                new vscode.LanguageModelToolCallPart('call-1', 'search', {
                    query: 'cats',
                }),
            ],
        ]);
    });
});

describe('message conversion', () => {
    const { User, Assistant } = vscode.LanguageModelChatMessageRole;
    const text = (value: string) => new vscode.LanguageModelTextPart(value);

    /** returns the messages sent to the API, or undefined if none were */
    async function convert(
        ...input: [vscode.LanguageModelChatMessageRole, unknown[]][]
    ): Promise<Anthropic.MessageParam[] | undefined> {
        streamSpy.mockClear();
        const provider = createProvider(
            { stop_reason: 'end_turn', content: [] },
            []
        );
        const requestMessages = input.map(([role, content]) => ({
            role,
            content,
            name: undefined,
        })) as unknown as vscode.LanguageModelChatRequestMessage[];
        await respond(provider, {}, requestMessages).response;
        return streamSpy.mock.lastCall?.[0].messages;
    }

    it('merges consecutive messages with the same role', async () => {
        expect(
            await convert(
                [User, [text('a')]],
                [User, [text('b')]],
                [Assistant, [text('c')]],
                [User, [text('d')]]
            )
        ).toEqual([
            {
                role: 'user',
                content: [
                    { type: 'text', text: 'a' },
                    { type: 'text', text: 'b' },
                ],
            },
            { role: 'assistant', content: [{ type: 'text', text: 'c' }] },
            { role: 'user', content: [{ type: 'text', text: 'd' }] },
        ]);
    });

    it('drops empty messages and merges the ones around them', async () => {
        const result = await convert(
            [User, [text('a')]],
            [Assistant, [text('')]],
            [User, [text('b')]]
        );
        expect(result).toHaveLength(1);
        expect(result?.[0].content).toHaveLength(2);
    });

    it('sends no request if all messages are empty', async () => {
        expect(await convert([User, [text('')]], [User, []])).toBeUndefined();
        expect(streamSpy).not.toHaveBeenCalled();
    });

    it('converts tool calls and their results', async () => {
        expect(
            await convert(
                [
                    Assistant,
                    [
                        new vscode.LanguageModelToolCallPart('1', 'search', {
                            query: 'cats',
                        }),
                    ],
                ],
                [
                    User,
                    [new vscode.LanguageModelToolResultPart('1', [text('ok')])],
                ]
            )
        ).toEqual([
            {
                role: 'assistant',
                content: [
                    {
                        type: 'tool_use',
                        id: '1',
                        name: 'search',
                        input: { query: 'cats' },
                    },
                ],
            },
            {
                role: 'user',
                content: [
                    {
                        type: 'tool_result',
                        tool_use_id: '1',
                        content: [{ type: 'text', text: 'ok' }],
                    },
                ],
            },
        ]);
    });

    it('never sends empty tool result content', async () => {
        const result = await convert([
            User,
            [new vscode.LanguageModelToolResultPart('1', [])],
        ]);
        expect(result?.[0].content).toEqual([
            {
                type: 'tool_result',
                tool_use_id: '1',
                content: [{ type: 'text', text: '' }],
            },
        ]);
    });

    it('converts images, also in tool results, and drops other data', async () => {
        const image = vscode.LanguageModelDataPart.image(
            new Uint8Array([1, 2, 3]),
            'image/png'
        );
        const other = vscode.LanguageModelDataPart.text('x', 'text/plain');
        const imageBlock = {
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: 'AQID' },
        };

        const result = await convert([
            User,
            [
                new vscode.LanguageModelToolResultPart('1', [image, other]),
                image,
                other,
            ],
        ]);
        expect(result?.[0].content).toEqual([
            { type: 'tool_result', tool_use_id: '1', content: [imageBlock] },
            imageBlock,
        ]);
    });
});

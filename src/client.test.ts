import { describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';

import { AnthropicClient } from './client';
import { ChatModelProvider, fetchAvailableModels } from './provider';

// These tests use the real SDK client and only replace the network, so they
// also notice when an SDK update breaks something.

const fetch = vi.fn<typeof globalThis.fetch>();
const client = new AnthropicClient({
    apiKey: 'test-key',
    maxRetries: 0,
    openTelemetry: false,
    fetch,
});

function mockModels(models: object[], hasMore = false) {
    fetch.mockResolvedValueOnce(
        Response.json({ data: models, has_more: hasMore, last_id: 'last' })
    );
}

describe('fetchAvailableModels', () => {
    it('converts model info and sends the API key', async () => {
        mockModels([
            {
                id: 'claude-opus-5-6',
                display_name: 'Claude Opus 5.6',
                max_input_tokens: 1000000,
                max_tokens: 128000,
                capabilities: { image_input: { supported: false } },
            },
        ]);

        expect(await fetchAvailableModels(client)).toEqual([
            {
                id: 'claude-opus-5-6',
                name: 'Claude Opus 5.6',
                family: 'claude',
                version: '5.6',
                maxInputTokens: 872000,
                maxOutputTokens: 128000,
                capabilities: { toolCalling: true, imageInput: false },
            },
        ]);
        const headers = new Headers(fetch.mock.lastCall?.[1]?.headers);
        expect(headers.get('authorization')).toBe('Bearer test-key');
    });

    it('uses defaults for missing limits and capabilities', async () => {
        mockModels([{ id: 'claude-opus-5-6' }]);

        expect(await fetchAvailableModels(client)).toMatchObject([
            {
                maxInputTokens: 136000,
                maxOutputTokens: 64000,
                capabilities: { imageInput: true },
            },
        ]);
    });

    it('fetches all pages', async () => {
        mockModels([{ id: 'a' }], true);
        mockModels([{ id: 'b' }]);

        expect(await fetchAvailableModels(client)).toMatchObject([
            { id: 'a' },
            { id: 'b' },
        ]);
        expect(String(fetch.mock.lastCall?.[0])).toContain('after_id=last');
    });

    it.each([
        ['claude-opus-5-6', '5.6'],
        ['claude-sonnet-4-5-20250929', '4.5'],
        ['claude-opus-5', '5'],
        ['claude-sonnet-4-20250514', '4'],
        ['something-else', '1.0'],
    ])('parses the version of %s as %s', async (id, version) => {
        mockModels([{ id }]);
        expect(await fetchAvailableModels(client)).toMatchObject([{ version }]);
    });

    it('reports API errors', async () => {
        fetch.mockResolvedValueOnce(
            Response.json({ error: { message: 'bad key' } }, { status: 401 })
        );
        await expect(fetchAvailableModels(client)).rejects.toThrow('bad key');
    });
});

it('streams text and stops without an error when cancelled', async () => {
    const events = [
        { type: 'message_start', message: { content: [], usage: {} } },
        {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
        },
        {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'Hi' },
        },
    ];
    // the stream is never closed, so only cancelling can end the request
    const body = new ReadableStream({
        start: (controller) => {
            for (const event of events) {
                const data = JSON.stringify(event);
                controller.enqueue(
                    new TextEncoder().encode(
                        `event: ${event.type}\ndata: ${data}\n\n`
                    )
                );
            }
        },
    });
    fetch.mockResolvedValueOnce(new Response(body));

    let cancel = () => {};
    const report = vi.fn(() => cancel());
    await new ChatModelProvider(client).provideLanguageModelChatResponse(
        { id: 'claude-test', maxOutputTokens: 100 } as never,
        [
            {
                role: vscode.LanguageModelChatMessageRole.User,
                content: [new vscode.LanguageModelTextPart('hello')],
                name: undefined,
            },
        ],
        {} as never,
        { report },
        {
            isCancellationRequested: false,
            onCancellationRequested: (listener) => {
                cancel = () => listener(undefined);
                return { dispose: () => {} };
            },
        }
    );

    expect(report.mock.calls).toEqual([
        [new vscode.LanguageModelTextPart('Hi')],
    ]);
});

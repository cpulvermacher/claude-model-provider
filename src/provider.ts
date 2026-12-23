import * as vscode from 'vscode';

import { type Anthropic, AnthropicClient, APIUserAbortError } from './client';
import { convertDataPart } from './content';
import { getApiKey, promptAndStoreApiKey, updateApiKey } from './secrets';
import { countTokens } from './tokenCount';

// Sent when VS Code requires the model to call a tool. The API has a setting
// for this (`tool_choice: { type: 'any' }`), but newer models return an error
// if we use it. We can't look up which models support it, so we tell the model
// to call a tool in the system prompt instead.
const TOOL_REQUIRED_INSTRUCTION =
    'You must call at least one of the provided tools in your response. ' +
    'Do not answer with text alone.';

export async function initializeProvider(context: vscode.ExtensionContext) {
    let apiKey = await getApiKey(context);
    if (!apiKey) {
        apiKey = await promptAndStoreApiKey(context);
    }

    let anthropic: AnthropicClient;
    let availableModels: vscode.LanguageModelChatInformation[];
    try {
        // don't share request data with other extensions
        anthropic = new AnthropicClient({ apiKey, openTelemetry: false });
        availableModels = await fetchAvailableModels(anthropic);
    } catch (error) {
        const updateApiKeyAction = 'Update API Key';
        const abortAction = 'Abort';
        const action = await vscode.window.showErrorMessage(
            `Failed to initialize Anthropic client: ${error}`,
            updateApiKeyAction,
            abortAction
        );

        if (action === updateApiKeyAction) {
            await updateApiKey(context);
            return await initializeProvider(context);
        }
        throw error;
    }

    return new ChatModelProvider(anthropic, availableModels);
}

export async function fetchAvailableModels(anthropic: AnthropicClient) {
    try {
        // the API returns models in pages, the loop fetches all of them
        const models: Anthropic.ModelInfo[] = [];
        for await (const model of anthropic.models.list()) {
            models.push(model);
        }

        return models.map((model) => {
            // Extract version from model ID, ignoring the date (e.g.,
            // "claude-sonnet-4-5-20250929" -> "4.5", "claude-opus-5" -> "5")
            const versionMatch = model.id.match(
                /^claude-[a-z]+-(\d+)(?:-(\d{1,2}))?(?!\d)/
            );
            const version = versionMatch
                ? versionMatch.slice(1).filter(Boolean).join('.')
                : '1.0';

            const maxOutputTokens = model.max_tokens ?? 64000;
            const maxInputTokens =
                (model.max_input_tokens ?? 200000) - maxOutputTokens;

            return {
                id: model.id,
                name: model.display_name,
                family: 'claude',
                version: version,
                maxOutputTokens,
                maxInputTokens,
                capabilities: {
                    toolCalling: true,
                    imageInput:
                        model.capabilities?.image_input.supported ?? true,
                },
            };
        });
    } catch (error) {
        throw new Error(`Failed to fetch models: ${error}`);
    }
}

export class ChatModelProvider implements vscode.LanguageModelChatProvider {
    constructor(
        private anthropic: AnthropicClient,
        private availableModels: vscode.LanguageModelChatInformation[] = []
    ) {}

    async provideLanguageModelChatInformation(
        _options: vscode.PrepareLanguageModelChatModelOptions,
        _token: vscode.CancellationToken
    ) {
        return this.availableModels;
    }

    async provideLanguageModelChatResponse(
        model: vscode.LanguageModelChatInformation,
        messages: readonly vscode.LanguageModelChatRequestMessage[],
        options: vscode.ProvideLanguageModelChatResponseOptions,
        progress: vscode.Progress<vscode.LanguageModelResponsePart>,
        token: vscode.CancellationToken
    ): Promise<void> {
        const anthropicMessages = this.convertMessages(messages);
        if (anthropicMessages.length === 0) {
            return;
        }

        const stream = this.anthropic.messages.stream(
            this.createModelParamsStreaming(model, anthropicMessages, options)
        );

        // Stream text deltas as they arrive.
        stream.on('text', (text) => {
            progress.report(new vscode.LanguageModelTextPart(text));
        });

        token.onCancellationRequested(() => stream.abort());

        let finalMessage: Anthropic.Message;
        try {
            // finalMessage() always settles: it resolves on success and
            // rejects on error or abort, so the response can never hang.
            finalMessage = await stream.finalMessage();
        } catch (error) {
            if (error instanceof APIUserAbortError) {
                return;
            }
            throw error;
        }

        // A safety classifier declined the request. This arrives as a normal
        // response with no (or truncated) content, so surface it as an error
        // instead of letting it look like an empty answer.
        if (finalMessage.stop_reason === 'refusal') {
            const details = finalMessage.stop_details;
            throw new Error(
                `${model.name} declined the request ` +
                    `(category: ${details?.category ?? 'unknown'}). ` +
                    (details?.explanation ?? '')
            );
        }

        // The response hit the output limit (which includes thinking) and was
        // cut off. What was streamed is still usable, so append a marker
        // rather than failing the request.
        if (finalMessage.stop_reason === 'max_tokens') {
            progress.report(
                new vscode.LanguageModelTextPart(
                    `\n\n[Response truncated: reached the ` +
                        `${model.maxOutputTokens}-token output limit.]`
                )
            );
        }

        // Text was already streamed above; here we surface any tool calls the
        // model decided to make.
        for (const block of finalMessage.content) {
            if (block.type === 'tool_use') {
                progress.report(
                    new vscode.LanguageModelToolCallPart(
                        block.id,
                        block.name,
                        (block.input ?? {}) as object
                    )
                );
            }
        }
    }

    async provideTokenCount(
        model: vscode.LanguageModelChatInformation,
        text: string | vscode.LanguageModelChatRequestMessage,
        token: vscode.CancellationToken
    ): Promise<number> {
        return countTokens(this.anthropic, model, text, token);
    }

    private createModelParamsStreaming(
        model: vscode.LanguageModelChatInformation,
        messages: Anthropic.MessageParam[],
        options: vscode.ProvideLanguageModelChatResponseOptions
    ): Anthropic.MessageCreateParamsStreaming {
        const tools = this.convertTools(options.tools);
        const toolRequired =
            tools !== undefined &&
            options.toolMode === vscode.LanguageModelChatToolMode.Required;
        const promptCaching = vscode.workspace
            .getConfiguration('claude-model-provider')
            .get<boolean>('promptCaching', true);
        return {
            messages,
            stream: true,
            model: model.id,
            max_tokens: model.maxOutputTokens,
            // enable automatic caching of the request prefix at block level
            ...(promptCaching && {
                cache_control: { type: 'ephemeral' },
            }),
            ...(tools && {
                tools,
                tool_choice: { type: 'auto' },
            }),
            ...(toolRequired && { system: TOOL_REQUIRED_INSTRUCTION }),
        };
    }

    private convertTools(
        tools: readonly vscode.LanguageModelChatTool[] | undefined
    ): Anthropic.Tool[] | undefined {
        if (!tools || tools.length === 0) {
            return undefined;
        }

        return tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: (tool.inputSchema as Anthropic.Tool.InputSchema) ?? {
                type: 'object',
            },
        }));
    }

    private convertMessages(
        messages: readonly vscode.LanguageModelChatRequestMessage[]
    ): Anthropic.MessageParam[] {
        const result: Anthropic.MessageParam[] = [];

        for (const message of messages) {
            const role =
                message.role === vscode.LanguageModelChatMessageRole.Assistant
                    ? 'assistant'
                    : 'user';
            const content = this.convertContentParts(message.content);
            if (content.length === 0) {
                continue;
            }

            // The Anthropic API requires roles to alternate, so merge
            // consecutive messages that share the same role.
            const previous = result[result.length - 1];
            if (previous && previous.role === role) {
                (previous.content as Anthropic.ContentBlockParam[]).push(
                    ...content
                );
            } else {
                result.push({ role, content });
            }
        }

        return result;
    }

    private convertContentParts(
        parts: ReadonlyArray<unknown>
    ): Anthropic.ContentBlockParam[] {
        const blocks: Anthropic.ContentBlockParam[] = [];

        for (const part of parts) {
            if (part instanceof vscode.LanguageModelTextPart) {
                if (part.value.length > 0) {
                    blocks.push({ type: 'text', text: part.value });
                }
            } else if (part instanceof vscode.LanguageModelToolCallPart) {
                blocks.push({
                    type: 'tool_use',
                    id: part.callId,
                    name: part.name,
                    input: part.input,
                });
            } else if (part instanceof vscode.LanguageModelToolResultPart) {
                blocks.push({
                    type: 'tool_result',
                    tool_use_id: part.callId,
                    content: this.convertToolResultContent(part.content),
                });
            } else if (part instanceof vscode.LanguageModelDataPart) {
                const block = convertDataPart(part);
                if (block) {
                    blocks.push(block);
                }
            }
        }

        return blocks;
    }

    private convertToolResultContent(
        parts: ReadonlyArray<unknown>
    ): Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam> {
        const blocks: Array<
            Anthropic.TextBlockParam | Anthropic.ImageBlockParam
        > = [];

        for (const part of parts) {
            if (part instanceof vscode.LanguageModelTextPart) {
                blocks.push({ type: 'text', text: part.value });
            } else if (part instanceof vscode.LanguageModelDataPart) {
                const block = convertDataPart(part);
                if (block) {
                    blocks.push(block);
                }
            }
        }

        // tool_result content must not be empty
        if (blocks.length === 0) {
            blocks.push({ type: 'text', text: '' });
        }

        return blocks;
    }
}

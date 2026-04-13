#!/usr/bin/env -S pnpm tsx

import minimist from 'minimist';
import { jsonRpc, lpApiEndpoint } from 'shared/json_rpc';
import { runWithTimeoutAndExit } from 'shared/utils';
import { globalLogger as logger } from 'shared/utils/logger';

type RpcAccountEntry = [accountId: string, vanityName: string];
type BatchMode = 'json-rpc' | 'native';

type JsonRpcRequest = {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params: unknown[];
};

type JsonRpcBatchRequest = {
  jsonrpc: '2.0';
  id: number;
  method: 'cf_account_info';
  params: [accountId: string];
};

type JsonRpcBatchSuccess<Result> = {
  jsonrpc: '2.0';
  id: number;
  result: Result;
};

type JsonRpcBatchError = {
  jsonrpc: '2.0';
  id: number;
  error: {
    code: number;
    message: string;
    data?: unknown;
  };
};

type JsonRpcBatchResponse<Result> = JsonRpcBatchSuccess<Result> | JsonRpcBatchError;

type JsonRpcBatchResult<Result> = {
  responses: JsonRpcBatchResponse<Result>[];
  responseBytes: number;
};

type JsonRpcCallResult<Result> = {
  result: Result;
  responseBytes: number;
};

const args = minimist(process.argv.slice(2), {
  string: ['endpoint', 'mode'],
  default: {
    endpoint: process.env.STATE_CHAIN_ENDPOINT ?? lpApiEndpoint,
    mode: 'json-rpc',
    timeout: 120,
  },
});

function elapsedMilliseconds(startNs: bigint): number {
  return Number(process.hrtime.bigint() - startNs) / 1_000_000;
}

async function callJsonRpc<Result>(
  endpoint: string,
  request: JsonRpcRequest,
): Promise<JsonRpcCallResult<Result>> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw new Error(`JSON-RPC request failed with HTTP ${response.status}`);
  }

  const responseText = await response.text();
  const responseBytes = Buffer.byteLength(responseText, 'utf8');
  const data: unknown = JSON.parse(responseText) as unknown;

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error('Expected a single JSON-RPC response object.');
  }

  const jsonRpcResponse = data as JsonRpcBatchResponse<Result>;
  if ('error' in jsonRpcResponse) {
    throw new Error(
      `JSON-RPC request failed: [${jsonRpcResponse.error.code}] ${jsonRpcResponse.error.message}`,
    );
  }

  return {
    result: jsonRpcResponse.result,
    responseBytes,
  };
}

async function batchJsonRpc<Result>(
  endpoint: string,
  requests: JsonRpcBatchRequest[],
): Promise<JsonRpcBatchResult<Result>> {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(requests),
  });

  if (!response.ok) {
    throw new Error(`Batch JSON-RPC request failed with HTTP ${response.status}`);
  }

  const responseText = await response.text();
  const responseBytes = Buffer.byteLength(responseText, 'utf8');
  const data: unknown = JSON.parse(responseText) as unknown;

  if (!Array.isArray(data)) {
    throw new Error('Expected a JSON-RPC batch response array.');
  }

  return {
    responses: data as JsonRpcBatchResponse<Result>[],
    responseBytes,
  };
}

async function main(): Promise<void> {
  const endpoint = String(args.endpoint);
  const mode = String(args.mode) as BatchMode;

  if (mode !== 'json-rpc' && mode !== 'native') {
    throw new Error(`Invalid mode: ${mode}. Expected one of: json-rpc, native`);
  }

  logger.info(`Fetching accounts from ${endpoint}`);
  const accountsStart = process.hrtime.bigint();
  const accounts = (await jsonRpc(logger, 'cf_accounts', [], endpoint)) as unknown as RpcAccountEntry[];
  const accountsElapsedMs = elapsedMilliseconds(accountsStart);

  logger.info(`Fetched ${accounts.length} accounts in ${accountsElapsedMs.toFixed(2)} ms`);
  logger.info(`Using ${mode} account info mode`);

  let newCount = Math.floor(accounts.length);
  logger.info(`Requesting data for ${newCount} accounts`);
  let accountIds = accounts.map(([accountId]) => accountId);
  accountIds = accountIds.slice(0,newCount);

  if (mode === 'native') {
    const request = {
      jsonrpc: '2.0' as const,
      id: 1,
      method: 'cf_accounts_info',
      params: [accountIds, true],
    };

    const payloadBytes = Buffer.byteLength(JSON.stringify(request), 'utf8');
    logger.info(
      `Sending native cf_accounts_info request for ${accountIds.length} accounts (${payloadBytes} bytes)`,
    );

    const batchStart = process.hrtime.bigint();
    const { result, responseBytes } = await callJsonRpc<unknown[]>(endpoint, request);
    const batchElapsedMs = elapsedMilliseconds(batchStart);

    logger.info(`Request completed in ${batchElapsedMs.toFixed(2)} ms`);
    logger.info(`Returned ${result.length}/${accountIds.length} account_info records`);
    logger.info(`Batch response size: ${responseBytes} bytes`);
    logger.info(`Average batch time per account: ${(batchElapsedMs / accountIds.length).toFixed(2)} ms`);

    if (result.length !== accountIds.length) {
      logger.warn(`Expected ${accountIds.length} account_info records but received ${result.length}`);
    }

    logger.info('Native cf_accounts_info request succeeded');
    return;
  }

  const requestById = new Map<number, string>();
  const batchRequests = accounts.map(([accountId], index) => {
    const id = index + 1;
    requestById.set(id, accountId);

    return {
      jsonrpc: '2.0' as const,
      id,
      method: 'cf_account_info' as const,
      params: [accountId] as [string],
    };
  });

  const payloadBytes = Buffer.byteLength(JSON.stringify(batchRequests), 'utf8');
  logger.info(
    `Sending batched cf_account_info request for ${batchRequests.length} accounts (${payloadBytes} bytes)`,
  );

  const batchStart = process.hrtime.bigint();
  const { responses, responseBytes } = await batchJsonRpc<unknown>(endpoint, batchRequests);
  const batchElapsedMs = elapsedMilliseconds(batchStart);

  const responseById = new Map<number, JsonRpcBatchResponse<unknown>>(
    responses.map((response) => [response.id, response]),
  );
  const missingAccountIds = batchRequests
    .filter((request) => !responseById.has(request.id))
    .map((request) => request.params[0]);

  const errors = responses.flatMap((response) => {
    if (!('error' in response)) {
      return [];
    }

    return [
      {
        accountId: requestById.get(response.id) ?? `unknown-request-id-${response.id}`,
        code: response.error.code,
        message: response.error.message,
      },
    ];
  });

  logger.info(`Batch completed in ${batchElapsedMs.toFixed(2)} ms`);
  logger.info(`Returned ${responses.length}/${batchRequests.length} responses`);
  logger.info(`Batch response size: ${responseBytes} bytes`);
  logger.info(`Average batch time per account: ${(batchElapsedMs / batchRequests.length).toFixed(2)} ms`);

  if (missingAccountIds.length > 0) {
    logger.warn(`Missing ${missingAccountIds.length} account_info responses`);
    logger.warn(`First missing account: ${missingAccountIds[0]}`);
  }

  if (errors.length > 0) {
    logger.error(`Batch returned ${errors.length} errors`);
    for (const error of errors.slice(0, 5)) {
      logger.error(
        `cf_account_info failed for ${error.accountId}: [${error.code}] ${error.message}`,
      );
    }

    throw new Error(`Batched cf_account_info request failed for ${errors.length} accounts.`);
  }

  logger.info('All cf_account_info responses succeeded');
}

await runWithTimeoutAndExit(main(), Number(args.timeout));
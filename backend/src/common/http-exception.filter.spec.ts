import { jest } from '@jest/globals';
import { BadRequestException, type ArgumentsHost, Logger } from '@nestjs/common';
import { AllExceptionsFilter } from './http-exception.filter.js';

function makeHost(requestId = 'req-123') {
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status, getHeader: jest.fn() };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ id: requestId }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  return { host, status, json };
}

describe('AllExceptionsFilter', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('hides details of unexpected errors behind a generic 500 with the request id', () => {
    const { host, status, json } = makeHost();
    new AllExceptionsFilter().catch(new Error('secret db password leaked'), host);
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({
      statusCode: 500,
      error: 'Internal Server Error',
      message: 'Internal server error',
      requestId: 'req-123',
    });
  });

  it('passes HttpException status and message through', () => {
    const { host, status, json } = makeHost();
    new AllExceptionsFilter().catch(new BadRequestException(['a must be a string']), host);
    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 400,
        message: ['a must be a string'],
        requestId: 'req-123',
      }),
    );
  });
});

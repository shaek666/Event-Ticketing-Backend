declare global {
  namespace Express {
    interface Request {
      id?: string | number | object;
    }
  }
}
export {};

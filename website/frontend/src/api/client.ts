import { byId } from "./contract/endpoints";
import type { Transport, TransportRequest } from "./transport";
import type {
  Accepted,
  AvailabilityQuery,
  AvailabilityResponse,
  Branch,
  RateCard,
  BranchToday,
  CheckoutResponse,
  ExtendRequest,
  Invoice,
  Licence,
  LicenceCreateRequest,
  LicenceCreated,
  LicenceVerified,
  LicenceVerifyRequest,
  LoginRequest,
  LoginResponse,
  MaintenanceCreateRequest,
  MaintenanceRecord,
  Me,
  MfaEnrollOut,
  PasswordResetConfirm,
  PasswordResetRequest,
  PresignedUrl,
  PresignedUrlRequest,
  Problem,
  Quote,
  QuoteRequest,
  ReleaseRequest,
  ReleaseResponse,
  Reservation,
  ReservationCreated,
  ReserveRequest,
  ReturnRequest,
  ReturnResponse,
  SignupRequest,
  SignupResponse,
  TokenResponse,
  TotpRequest,
  Vehicle,
  VehicleCreateRequest,
  VehiclePatchRequest,
  VehiclesQuery,
  WaiverRequest,
} from "./types";

/** A non-2xx response carrying problem+json (RFC 9457). Extra members stay on `.problem`. */
export class ApiProblem extends Error {
  readonly problem: Problem;
  constructor(problem: Problem) {
    super(
      problem.detail ? `${problem.title}: ${problem.detail}` : problem.title,
    );
    this.name = "ApiProblem";
    this.problem = problem;
  }
  get status(): number {
    return this.problem.status;
  }
}

/** The request never got an answer (offline, DNS, CORS, aborted). */
export class ApiNetworkError extends Error {
  constructor(cause?: unknown) {
    super("Could not reach the server");
    this.name = "ApiNetworkError";
    this.cause = cause;
  }
}

/** A 2xx response whose body does not match the contract schema. */
export class ApiContractError extends Error {
  constructor(
    readonly endpoint: string,
    readonly issues: unknown,
  ) {
    super(`Response from ${endpoint} does not match the contract`);
    this.name = "ApiContractError";
  }
}

export const newIdempotencyKey = (): string => crypto.randomUUID();

export interface ApiClientOptions {
  transport: Transport;
  getAccessToken?: () => string | null | undefined;
}

type Query = Record<string, string | undefined>;
interface CallOptions {
  params?: Record<string, string | number>;
  query?: Query;
  body?: unknown;
  idempotencyKey?: string;
  /** Overrides the session token, e.g. the MFA setup token. */
  token?: string;
}

function isProblemBody(b: unknown): b is Problem {
  return (
    typeof b === "object" &&
    b !== null &&
    typeof (b as Problem).title === "string" &&
    typeof (b as Problem).status === "number"
  );
}

export function createApiClient({
  transport,
  getAccessToken,
}: ApiClientOptions) {
  async function call<T>(id: string, opts: CallOptions = {}): Promise<T> {
    const row = byId(id);
    let path = row.path;
    for (const [k, v] of Object.entries(opts.params ?? {})) {
      path = path.replace(`{${k}}`, encodeURIComponent(String(v)));
    }

    const headers: Record<string, string> = { Accept: "application/json" };
    // F3 (Opus): session handling (token refresh on 401, CSRF header, cookies) goes here.
    const token = opts.token ?? getAccessToken?.();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;

    const req: TransportRequest = {
      method: row.method,
      path,
      query: opts.query,
      headers,
      body: opts.body,
    };

    let res;
    try {
      res = await transport(req);
    } catch (err) {
      throw new ApiNetworkError(err);
    }

    if (res.status < 200 || res.status >= 300) {
      throw new ApiProblem(
        isProblemBody(res.body)
          ? res.body
          : {
              type: "about:blank",
              title: "Request failed",
              status: res.status,
              detail: "",
            },
      );
    }

    const parsed = row.responseSchema.safeParse(res.body);
    if (!parsed.success)
      throw new ApiContractError(
        `${row.method} ${row.path}`,
        parsed.error.issues,
      );
    return parsed.data as T;
  }

  const q = (o: object): Query =>
    Object.fromEntries(
      Object.entries(o).map(([k, v]) => [
        k,
        v === undefined ? undefined : String(v),
      ]),
    );

  return {
    // Auth / account
    signup: (body: SignupRequest) => call<SignupResponse>("signup", { body }),
    login: (body: LoginRequest) => call<LoginResponse>("login", { body }),
    refresh: () => call<TokenResponse>("refresh"),
    logout: () => call<void>("logout"),
    requestPasswordReset: (body: PasswordResetRequest) =>
      call<Accepted>("requestPasswordReset", { body }),
    confirmPasswordReset: (body: PasswordResetConfirm) =>
      call<void>("confirmPasswordReset", { body }),
    enrollMfa: (setupToken?: string) =>
      call<MfaEnrollOut>("enrollMfa", { token: setupToken }),
    confirmMfa: (body: TotpRequest, setupToken?: string) =>
      call<TokenResponse>("confirmMfa", { body, token: setupToken }),
    me: () => call<Me>("me"),
    presignUpload: (body: PresignedUrlRequest) =>
      call<PresignedUrl>("presignUpload", { body }),
    submitLicence: (body: LicenceCreateRequest) =>
      call<LicenceCreated>("submitLicence", { body }),
    getLicence: (id: string) => call<Licence>("getLicence", { params: { id } }),
    verifyLicence: (id: string, body: LicenceVerifyRequest) =>
      call<LicenceVerified>("verifyLicence", { params: { id }, body }),
    // Fleet / booking
    branches: () => call<Branch[]>("branches"),
    rates: () => call<RateCard>("rates"),
    vehicles: (query: VehiclesQuery = {}) =>
      call<Vehicle[]>("vehicles", { query: q(query) }),
    vehicle: (id: number) => call<Vehicle>("vehicle", { params: { id } }),
    createVehicle: (body: VehicleCreateRequest) =>
      call<Vehicle>("createVehicle", { body }),
    updateVehicle: (id: number, body: VehiclePatchRequest) =>
      call<Vehicle>("updateVehicle", { params: { id }, body }),
    availability: (query: AvailabilityQuery) =>
      call<AvailabilityResponse>("availability", { query: q(query) }),
    quote: (body: QuoteRequest) => call<Quote>("quote", { body }),
    reserve: (body: ReserveRequest, idempotencyKey: string) =>
      call<ReservationCreated>("reserve", { body, idempotencyKey }),
    myReservations: () =>
      call<Reservation[]>("myReservations", { query: { mine: "true" } }),
    reservation: (id: string) =>
      call<Reservation>("reservation", { params: { id } }),
    cancelReservation: (id: string) =>
      call<Reservation>("cancelReservation", { params: { id } }),
    extendReservation: (id: string, body: ExtendRequest) =>
      call<Reservation>("extendReservation", { params: { id }, body }),
    // Billing
    invoice: (id: string) => call<Invoice>("invoice", { params: { id } }),
    checkout: (id: string) =>
      call<CheckoutResponse>("checkout", { params: { id } }),
    waive: (id: string, body: WaiverRequest) =>
      call<Invoice>("waive", { params: { id }, body }),
    // Desk / fleet
    branchToday: (branchId: string) =>
      call<BranchToday>("branchToday", { params: { id: branchId } }),
    releaseRental: (id: string, body: ReleaseRequest, idempotencyKey: string) =>
      call<ReleaseResponse>("releaseRental", {
        params: { id },
        body,
        idempotencyKey,
      }),
    returnRental: (id: string, body: ReturnRequest, idempotencyKey: string) =>
      call<ReturnResponse>("returnRental", {
        params: { id },
        body,
        idempotencyKey,
      }),
    maintenance: (vehicleId: number) =>
      call<MaintenanceRecord[]>("maintenance", { params: { id: vehicleId } }),
    addMaintenance: (vehicleId: number, body: MaintenanceCreateRequest) =>
      call<MaintenanceRecord>("addMaintenance", {
        params: { id: vehicleId },
        body,
      }),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

import { byId } from "./contract/endpoints";
import { readCookie } from "./session/csrf";
import type { Transport, TransportRequest } from "./transport";
import type {
  Accepted,
  AuditPage,
  AccountDeletionRequest,
  AuditQuery,
  AvailabilityQuery,
  AvailabilityResponse,
  Showcase,
  Branch,
  BranchBookingsQuery,
  BranchCode,
  CancelResult,
  CheckoutResponse,
  DamageReportPage,
  DamageReportsQuery,
  Dashboard,
  DataExport,
  DeletionResult,
  DeskBookingPage,
  DashboardQuery,
  DlqMessages,
  DlqMessagesQuery,
  DlqQueue,
  DlqQueueList,
  DlqReplay,
  ExportCsvQuery,
  ExtendRequest,
  ExtendResult,
  FleetStatus,
  Invoice,
  Licence,
  LicenceQueuePage,
  LicenceQueueQuery,
  LicenceCreateRequest,
  LicenceCreated,
  LicenceVerified,
  LicenceVerifyRequest,
  LoginRequest,
  LoginResponse,
  Maintenance,
  MaintenanceCreateRequest,
  Me,
  MfaEnrollOut,
  PasswordResetConfirm,
  PasswordResetRequest,
  PresignRentalPhotoRequest,
  PresignedUrl,
  PresignedUrlRequest,
  Problem,
  Quote,
  QuoteRequest,
  RateCard,
  RateScheduleRequest,
  RatesScheduled,
  ReleaseRequest,
  ReleaseResult,
  Rental,
  RentalList,
  Reservation,
  ReservationCreated,
  ReservationList,
  ReserveRequest,
  ReturnRequest,
  ReturnResult,
  SignupRequest,
  SetupLinkSent,
  SignupResponse,
  StaffUser,
  StaffUserCreateRequest,
  StaffUserCreated,
  StaffUserPage,
  StaffUserPatchRequest,
  StaffUsersQuery,
  TodayBoard,
  TodayQuery,
  TokenResponse,
  TotpRequest,
  Vehicle,
  VehicleCreateRequest,
  VehicleList,
  VehiclePatchRequest,
  VehiclesQuery,
  WaiverRequest,
} from "./types";

/** A non-2xx response carrying problem+json (RFC 9457). Extra members stay on `.problem`. */
export class ApiProblem extends Error {
  readonly problem: Problem;
  /** From the Retry-After header (whole seconds), e.g. on 429. Undefined when absent or not a number. */
  readonly retryAfterSeconds?: number;
  constructor(problem: Problem, retryAfterSeconds?: number) {
    super(
      problem.detail ? `${problem.title}: ${problem.detail}` : problem.title,
    );
    this.name = "ApiProblem";
    this.problem = problem;
    this.retryAfterSeconds = retryAfterSeconds;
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

/**
 * The session could not be renewed: the refresh after a 401 failed, or the retried call
 * got 401 again. The in-memory token is already cleared; send the user to sign in.
 */
export class SessionExpiredError extends Error {
  constructor() {
    super("Your session has ended. Please sign in again.");
    this.name = "SessionExpiredError";
  }
}

export const newIdempotencyKey = (): string => crypto.randomUUID();

export interface ApiClientOptions {
  transport: Transport;
  getAccessToken?: () => string | null | undefined;
  /**
   * Single-flight token refresh, owned by the session. Resolves the new access token,
   * or null when the session has ended. Without it a 401 is thrown as ApiProblem.
   */
  refreshAccessToken?: () => Promise<string | null>;
  /** Called when the call retried after a refresh still gets 401. */
  onSessionExpired?: () => void;
  /** Value for X-CSRF-Token on refresh and logout. Default: the `yb_csrf` cookie. */
  getCsrfToken?: () => string | null;
}

/** Calls that never carry the session token and never trigger a refresh on 401. */
const NO_SESSION = new Set([
  "signup",
  "login",
  "refresh",
  "logout",
  "requestPasswordReset",
  "confirmPasswordReset",
  "enrollMfa",
  "confirmMfa",
]);
/** Cookie endpoints that need the double-submit CSRF header. */
const CSRF = new Set(["refresh", "logout"]);

function retryAfter(headers: Record<string, string>): number | undefined {
  const v = headers["retry-after"];
  return v !== undefined && /^\d+$/.test(v.trim()) ? Number(v) : undefined;
}

type Query = Record<string, string | undefined>;
interface CallOptions {
  params?: Record<string, string | number>;
  query?: Query;
  body?: unknown;
  idempotencyKey?: string;
  /** Overrides the session token, e.g. the MFA setup token. */
  token?: string;
  /** Accept header, default application/json (the CSV export asks for text/csv). */
  accept?: string;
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
  refreshAccessToken,
  onSessionExpired,
  getCsrfToken = () => readCookie("yb_csrf"),
}: ApiClientOptions) {
  async function call<T>(id: string, opts: CallOptions = {}): Promise<T> {
    const row = byId(id);
    let path = row.path;
    for (const [k, v] of Object.entries(opts.params ?? {})) {
      path = path.replace(`{${k}}`, encodeURIComponent(String(v)));
    }

    // Session (F2): Bearer from memory; on 401 refresh once (shared by concurrent calls),
    // retry once; a second failure is SessionExpiredError.
    const usesSession = !opts.token && !NO_SESSION.has(id);
    const csrf = CSRF.has(id) ? getCsrfToken() : null;

    const send = async (token: string | null | undefined) => {
      const headers: Record<string, string> = {
        Accept: opts.accept ?? "application/json",
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (csrf) headers["X-CSRF-Token"] = csrf;
      if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
      const req: TransportRequest = {
        method: row.method,
        path,
        query: opts.query,
        headers,
        body: opts.body,
      };
      try {
        return await transport(req);
      } catch (err) {
        throw new ApiNetworkError(err);
      }
    };

    const sent = opts.token ?? (usesSession ? getAccessToken?.() : null);
    let res = await send(sent);

    if (res.status === 401 && usesSession && sent && refreshAccessToken) {
      // Another call may have refreshed already: then use its token instead of refreshing again
      // (a second refresh would replay a used refresh cookie and end the session).
      const current = getAccessToken?.();
      const next =
        current && current !== sent ? current : await refreshAccessToken();
      if (!next) throw new SessionExpiredError();
      res = await send(next); // same Idempotency-Key: a replay is safe
      if (res.status === 401) {
        onSessionExpired?.();
        throw new SessionExpiredError();
      }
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
        retryAfter(res.headers),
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
    licences: (query: LicenceQueueQuery = {}) =>
      call<LicenceQueuePage>("licences", { query: q(query) }),
    getLicence: (id: string) => call<Licence>("getLicence", { params: { id } }),
    verifyLicence: (id: string, body: LicenceVerifyRequest) =>
      call<LicenceVerified>("verifyLicence", { params: { id }, body }),
    // Public catalogue and booking
    rates: () => call<RateCard>("rates"),
    branches: () => call<Branch[]>("branches"),
    quote: (body: QuoteRequest) => call<Quote>("quote", { body }),
    availability: (query: AvailabilityQuery) =>
      call<AvailabilityResponse>("availability", { query: q(query) }),
    showcase: () => call<Showcase>("showcase"),
    reserve: (body: ReserveRequest, idempotencyKey: string) =>
      call<ReservationCreated>("reserve", { body, idempotencyKey }),
    myReservations: () =>
      call<ReservationList>("myReservations", { query: { mine: "true" } }),
    reservation: (id: string) =>
      call<Reservation>("reservation", { params: { id } }),
    cancelReservation: (id: string) =>
      call<CancelResult>("cancelReservation", { params: { id } }),
    extendReservation: (id: string, body: ExtendRequest) =>
      call<ExtendResult>("extendReservation", { params: { id }, body }),
    // Staff: fleet
    vehicles: (query: VehiclesQuery = {}) =>
      call<VehicleList>("vehicles", { query: q(query) }),
    createVehicle: (body: VehicleCreateRequest) =>
      call<Vehicle>("createVehicle", { body }),
    updateVehicle: (id: number, body: VehiclePatchRequest) =>
      call<Vehicle>("updateVehicle", { params: { id }, body }),
    // Billing
    invoice: (id: string) => call<Invoice>("invoice", { params: { id } }),
    checkout: (id: string) =>
      call<CheckoutResponse>("checkout", { params: { id } }),
    waive: (id: string, body: WaiverRequest) =>
      call<Invoice>("waive", { params: { id }, body }),
    // Maintenance and desk rentals (B4)
    maintenance: (vehicleId: number) =>
      call<Maintenance>("maintenance", { params: { id: vehicleId } }),
    addMaintenance: (vehicleId: number, body: MaintenanceCreateRequest) =>
      call<Maintenance>("addMaintenance", {
        params: { id: vehicleId },
        body,
      }),
    findRental: (reservationId: string) =>
      call<RentalList>("findRental", {
        query: { reservation_id: reservationId },
      }),
    rental: (id: string) => call<Rental>("rental", { params: { id } }),
    presignRentalPhoto: (id: string, body: PresignRentalPhotoRequest) =>
      call<PresignedUrl>("presignRentalPhoto", { params: { id }, body }),
    releaseRental: (id: string, body: ReleaseRequest, idempotencyKey: string) =>
      call<ReleaseResult>("releaseRental", {
        params: { id },
        body,
        idempotencyKey,
      }),
    returnRental: (id: string, body: ReturnRequest, idempotencyKey: string) =>
      call<ReturnResult>("returnRental", {
        params: { id },
        body,
        idempotencyKey,
      }),
    branchToday: (branch: BranchCode, query: TodayQuery = {}) =>
      call<TodayBoard>("branchToday", {
        params: { id: branch },
        query: q(query),
      }),
    // Dead-letter queues (B5, it_admin only)
    dlqQueues: () => call<DlqQueueList>("dlqQueues"),
    dlqMessages: (queue: DlqQueue, query: DlqMessagesQuery = {}) =>
      call<DlqMessages>("dlqMessages", {
        params: { queue },
        query: q(query),
      }),
    replayDeadLetter: (queue: DlqQueue, messageId: string) =>
      call<DlqReplay>("replayDeadLetter", {
        params: { queue },
        body: { message_id: messageId },
      }),
    // Audit log and staff accounts (F5)
    listAudit: (query: AuditQuery = {}) =>
      call<AuditPage>("listAudit", { query: q(query) }),
    listStaffUsers: (query: StaffUsersQuery = {}) =>
      call<StaffUserPage>("listStaffUsers", { query: q(query) }),
    createStaffUser: (body: StaffUserCreateRequest) =>
      call<StaffUserCreated>("createStaffUser", { body }),
    updateStaffUser: (id: string, body: StaffUserPatchRequest) =>
      call<StaffUser>("updateStaffUser", { params: { id }, body }),
    resetStaffPassword: (id: string) =>
      call<SetupLinkSent>("resetStaffPassword", { params: { id } }),
    resetStaffTotp: (id: string) =>
      call<SetupLinkSent>("resetStaffTotp", { params: { id } }),
    // Reports (B5)
    reportDashboard: (query: DashboardQuery) =>
      call<Dashboard>("reportDashboard", { query: q(query) }),
    reportFleetStatus: () => call<FleetStatus>("reportFleetStatus"),
    /** The CSV text. The caller saves it as a Blob (a plain link cannot send the token). */
    reportExportCsv: (query: ExportCsvQuery) =>
      call<string>("reportExportCsv", { query: q(query), accept: "text/csv" }),
    // B7: desk search, damage reports, rate scheduling, privacy
    /** The search text goes in the query only for this call: never log, store or echo it. */
    searchBranchBookings: (branch: BranchCode, query: BranchBookingsQuery) =>
      call<DeskBookingPage>("searchBranchBookings", {
        params: { id: branch },
        query: q(query),
      }),
    listDamageReports: (query: DamageReportsQuery = {}) =>
      call<DamageReportPage>("listDamageReports", { query: q(query) }),
    putRates: (body: RateScheduleRequest) =>
      call<RatesScheduled>("putRates", { body }),
    /** The JSON text is the customer's own data: the caller saves it as a file and keeps no copy. */
    exportMyData: () => call<DataExport>("exportMyData"),
    /** The password is sent once in the body and never kept. */
    requestAccountDeletion: (body: AccountDeletionRequest) =>
      call<DeletionResult>("requestAccountDeletion", { body }),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;

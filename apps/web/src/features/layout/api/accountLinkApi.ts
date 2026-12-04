import type {
  AccountLinksResponse,
  CreateLinkCodeResponse,
  RedeemLinkCodeResponse,
} from '@tracknstick/contracts';
import { axiosInstance } from '@shared/services/api/axiosInstance';

export async function fetchAccountLinks(): Promise<AccountLinksResponse> {
  const response = await axiosInstance.get<AccountLinksResponse>(
    '/api/v1/account/links',
  );
  return response.data;
}

export async function createAccountLinkCode(): Promise<CreateLinkCodeResponse> {
  const response = await axiosInstance.post<CreateLinkCodeResponse>(
    '/api/v1/account/link-code',
  );
  return response.data;
}

export async function redeemAccountLinkCode(
  code: string,
): Promise<RedeemLinkCodeResponse> {
  const response = await axiosInstance.post<RedeemLinkCodeResponse>(
    '/api/v1/account/link',
    { code },
  );
  return response.data;
}

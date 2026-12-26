import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ChatTier, LlmAvailability } from '../../services/llm/provider-router';
import { api } from '../api/client';
import { equalFields } from '../equalFields';

type AvailabilityResult = { loading: boolean; status?: LlmAvailability; unavailable?: string };
const Availability = createContext<AvailabilityResult & { refresh?: () => void }>({ loading: false });

export function LlmAvailabilityProvider({ children }: { children: ReactNode }) {
  const [result, setResult] = useState<AvailabilityResult>({
    loading: true,
    unavailable: '正在读取模型可用状态…',
  });
  const request = useRef<AbortController | null>(null);
  const lastResult = useRef<LlmAvailability | 'failed' | undefined>(undefined);
  const refresh = useCallback(() => {
    if (document.visibilityState === 'hidden') return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    void api<LlmAvailability>('/api/llm/availability', { signal: controller.signal })
      .then((status) => {
        if (controller.signal.aborted) return;
        if (equalFields(lastResult.current, status)) return;
        lastResult.current = status;
        setResult({ loading: false, status });
      })
      .catch(() => {
        if (controller.signal.aborted || lastResult.current === 'failed') return;
        lastResult.current = 'failed';
        setResult({ loading: false, unavailable: '无法读取模型状态，请检查本机服务后重试。' });
      })
      .finally(() => {
        if (request.current === controller) request.current = null;
      });
  }, []);
  useEffect(() => {
    let timer: number | undefined;
    const poll = () => {
      if (!request.current) refresh();
    };
    const visibilityChanged = () => {
      window.clearInterval(timer);
      if (document.visibilityState === 'hidden') {
        request.current?.abort();
        request.current = null;
        return;
      }
      poll();
      timer = window.setInterval(poll, 3000);
    };
    visibilityChanged();
    document.addEventListener('visibilitychange', visibilityChanged);
    window.addEventListener('focus', poll);
    return () => {
      request.current?.abort();
      request.current = null;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibilityChanged);
      window.removeEventListener('focus', poll);
    };
  }, [refresh]);
  const value = useMemo(() => ({ ...result, refresh }), [result, refresh]);
  return <Availability.Provider value={value}>{children}</Availability.Provider>;
}

const reasons = {
  disabled: '模型已在本机配置中关闭。请启用后再使用此操作。',
  unconfigured: '尚未配置可用的模型。请在设置中补齐 Provider 配置。',
  unavailable: '当前模型连接不可用。恢复网络后，可在设置中手动测试连接。',
  authentication: '模型鉴权失败。请核对 API Key 或模型权限，再在设置中测试连接。',
};

export function useLlmAvailability() {
  return useContext(Availability);
}

export function useLlmAvailabilityState(tier: ChatTier = 'heavy'): { loading: boolean; disabled: string | undefined } {
  const { loading, status, unavailable } = useLlmAvailability();
  const availability = status?.[tier];
  const reason = availability?.reason;
  const message = reason && Object.hasOwn(reasons, reason) ? reasons[reason] : undefined;
  return { loading, disabled: message ?? (availability?.available === false ? reasons.unavailable : unavailable) };
}

export function useLlmDisabled(tier: ChatTier = 'heavy'): string | undefined {
  return useLlmAvailabilityState(tier).disabled;
}

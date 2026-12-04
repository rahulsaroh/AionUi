/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import {
  getTailscaleStatus,
  startTailscale,
  stopTailscale,
  openTailscaleAuth,
  downloadTailscaleInstaller,
  runTailscaleInstaller,
  getTailscalePeers,
  checkTailscaleInstalled,
} from '@/process/services/tailscale/tailscaleService';

export type TailscaleStatus = {
  installed: boolean;
  running: boolean;
  authenticated: boolean;
  tailscaleIP?: string;
  machineName?: string;
  exitNode?: string;
  error?: string;
};

export type TailscalePeer = {
  ip: string;
  name: string;
  online: boolean;
};

export function initTailscaleBridge(): void {
  ipcBridge.tailscale = {
    getStatus: ipcBridge.buildProvider<TailscaleStatus, void>('tailscale.get-status', async () => {
      return getTailscaleStatus();
    }),

    start: ipcBridge.buildProvider<boolean, void>('tailscale.start', async () => {
      return startTailscale();
    }),

    stop: ipcBridge.buildProvider<boolean, void>('tailscale.stop', async () => {
      return stopTailscale();
    }),

    openAuth: ipcBridge.buildProvider<void, void>('tailscale.open-auth', async () => {
      await openTailscaleAuth();
    }),

    downloadInstaller: ipcBridge.buildProvider<string | null, void>('tailscale.download-installer', async () => {
      return downloadTailscaleInstaller();
    }),

    runInstaller: ipcBridge.buildProvider<boolean, { path: string }>('tailscale.run-installer', async (params) => {
      return runTailscaleInstaller(params.path);
    }),

    checkInstalled: ipcBridge.buildProvider<boolean, void>('tailscale.check-installed', async () => {
      return checkTailscaleInstalled();
    }),

    getPeers: ipcBridge.buildProvider<TailscalePeer[], void>('tailscale.get-peers', async () => {
      return getTailscalePeers();
    }),
  };
}

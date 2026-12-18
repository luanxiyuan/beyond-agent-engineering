import type { Api } from '@shared/api'
import { mockApi } from './mockApi'

/** The real Api from the preload script in Electron, the in-memory mock in a plain browser. */
export const api: Api = window.api ?? mockApi

export const usingMock = !window.api

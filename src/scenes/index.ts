import type { SceneFactory, SceneId } from '../contracts';
import { create as proton } from './proton';
import { create as zeeman } from './zeeman';
import { create as crowd } from './crowd';
import { create as rf } from './rf';
import { create as relax } from './relax';
import { create as signal } from './signal';
import { create as imaging } from './imaging';

export const SCENES: Record<SceneId, SceneFactory> = { proton, zeeman, crowd, rf, relax, signal, imaging };

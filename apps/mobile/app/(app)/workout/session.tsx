import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, Dimensions, Vibration, Modal, AppState,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { MotiView } from 'moti';
import { useWorkoutStore, type CompletedSession } from '../../../src/stores/workoutStore';
import { shouldPersistSession } from '../../../src/lib/workoutPlan';
import { frCount } from '../../../src/lib/frLabels';
import { useThemeStore } from '../../../src/stores/themeStore';
import { showAlert, formatKgFr } from '@ziko/plugin-sdk';
import { useQueryClient } from '@tanstack/react-query';
import { localDateKey } from '../../../src/lib/localDate';
import { writeSessionTotals, saveWithRetry } from '../../../src/lib/sessionFinish';
import { invalidateHomeQueries } from '../../../src/lib/homeQueries';
import { resyncRemindersFromDb } from '@ziko/plugin-hydration/reminders';
import { supabase } from '../../../src/lib/supabase';
import type { ProgramExercise, Exercise } from '@ziko/plugin-sdk';
import { useTranslation, usePluginRegistry } from '@ziko/plugin-sdk';
import { awardWorkoutXP } from '@ziko/plugin-gamification/store';
import { playSound, playCountdownBeep, isSoundEnabled, setSoundEnabled } from '../../../src/lib/sounds';
import RestTimer from '../../../src/components/RestTimer';
import { DefaultStretchingCard } from '@ziko/plugin-stretching/components/DefaultStretchingCard';

let useHydrationStore: any = null;
try { useHydrationStore = require('@ziko/plugin-hydration').useHydrationStore; } catch {}

// RPE 1RM calculator (inline, no import needed from plugin)
const RPE10_PCT: Record<number, number> = {
  1: 100, 2: 97, 3: 94, 4: 91, 5: 89,
  6: 86, 7: 83, 8: 81, 9: 78, 10: 76,
  11: 74, 12: 71,
};
const RPE_VALUES_MODAL = [5, 5.5, 6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];
const REPS_MODAL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

function rpeCalc1RM(weight: number, reps: number, rpe: number): number {
  const base = RPE10_PCT[Math.min(12, Math.max(1, reps))] ?? 71;
  const pct = Math.max(10, base - (10 - rpe) * 4) / 100;
  return Math.round(weight / pct);
}
function rpeColor(rpe: number, theme: any): string {
  if (rpe <= 6) return theme.success;
  if (rpe <= 8) return theme.warn;
  return theme.danger;
}

function RPEModal({ visible, onClose, theme }: { visible: boolean; onClose: () => void; theme: any }) {
  const [weightText, setWeightText] = useState('100');
  const [reps, setReps] = useState(5);
  const [rpe, setRpe] = useState(8);

  const kg = parseFloat(weightText) || 0;
  const oneRM = kg > 0 ? rpeCalc1RM(kg, reps, rpe) : 0;
  const color = rpeColor(rpe, theme);
  const rir = Math.round((10 - rpe) * 2) / 2;

  const adj = (d: number) => {
    const next = Math.max(0, parseFloat(weightText || '0') + d);
    setWeightText(String(parseFloat(next.toFixed(1))));
  };

  const zones = [
    { label: '70%', pct: 0.7 }, { label: '75%', pct: 0.75 },
    { label: '80%', pct: 0.8 }, { label: '85%', pct: 0.85 },
    { label: '90%', pct: 0.9 }, { label: '95%', pct: 0.95 }, { label: '100%', pct: 1 },
  ];

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: theme.background }}>
        {/* Handle bar */}
        <View style={{ alignItems: 'center', paddingTop: 12, paddingBottom: 4 }}>
          <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: theme.border }} />
        </View>

        <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 60 }}>
          {/* Header */}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
            <View>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Ionicons name="calculator-outline" size={22} color={theme.text} /><Text style={{ color: theme.text, fontWeight: '900', fontSize: 22 }}>Calculateur RPE</Text></View>
              <Text style={{ color: theme.muted, fontSize: 13, marginTop: 2 }}>1RM estimé · Zones d'entraînement</Text>
            </View>
            <TouchableOpacity
              onPress={onClose}
              style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: theme.surface, borderWidth: 1, borderColor: theme.border, alignItems: 'center', justifyContent: 'center' }}
            >
              <Ionicons name="close" size={18} color={theme.muted} />
            </TouchableOpacity>
          </View>

          {/* Weight */}
          <Text style={{ color: theme.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginBottom: 8, textTransform: 'uppercase' }}>Charge (kg)</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 20 }}>
            <TextInput
              value={weightText}
              onChangeText={(v) => setWeightText(v.replace(',', '.'))}
              keyboardType="decimal-pad"
              style={{
                backgroundColor: theme.surface, borderRadius: 12, borderWidth: 2,
                borderColor: theme.primary, padding: 12, color: theme.text,
                fontWeight: '800', fontSize: 26, width: 100, textAlign: 'center',
              }}
            />
            <View style={{ flex: 1, gap: 6 }}>
              <View style={{ flexDirection: 'row', gap: 4 }}>
                {[-5, -2.5, -1].map((d) => (
                  <TouchableOpacity key={d} onPress={() => adj(d)}
                    style={{ flex: 1, backgroundColor: theme.danger + '15', borderRadius: 8, paddingVertical: 7, alignItems: 'center', borderWidth: 1, borderColor: theme.danger + '30' }}>
                    <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 12 }}>{d}</Text>
                  </TouchableOpacity>
                ))}
              </View>
              <View style={{ flexDirection: 'row', gap: 4 }}>
                {[1, 2.5, 5].map((d) => (
                  <TouchableOpacity key={d} onPress={() => adj(d)}
                    style={{ flex: 1, backgroundColor: theme.success + '15', borderRadius: 8, paddingVertical: 7, alignItems: 'center', borderWidth: 1, borderColor: theme.success + '30' }}>
                    <Text style={{ color: theme.success, fontWeight: '700', fontSize: 12 }}>+{d}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          </View>

          {/* Reps */}
          <Text style={{ color: theme.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginBottom: 8, textTransform: 'uppercase' }}>Répétitions</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 20 }}>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {REPS_MODAL.map((r) => {
                const sel = r === reps;
                return (
                  <TouchableOpacity key={r} onPress={() => setReps(r)}
                    style={{ width: 44, height: 44, borderRadius: 12, backgroundColor: sel ? theme.primary : theme.surface, borderWidth: 2, borderColor: sel ? theme.primary : theme.border, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: sel ? '#fff' : theme.text, fontWeight: '800', fontSize: 15 }}>{r}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </ScrollView>

          {/* RPE */}
          <Text style={{ color: theme.muted, fontSize: 11, fontWeight: '700', letterSpacing: 0.5, marginBottom: 8, textTransform: 'uppercase' }}>RPE</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 8 }}>
            <View style={{ flexDirection: 'row', gap: 6 }}>
              {RPE_VALUES_MODAL.map((r) => {
                const sel = r === rpe;
                const c = rpeColor(r, theme);
                return (
                  <TouchableOpacity key={r} onPress={() => setRpe(r)}
                    style={{ minWidth: 50, paddingHorizontal: 8, height: 50, borderRadius: 12, backgroundColor: sel ? c : theme.surface, borderWidth: 2, borderColor: sel ? c : theme.border, alignItems: 'center', justifyContent: 'center' }}>
                    <Text style={{ color: sel ? '#fff' : c, fontWeight: '800', fontSize: 14 }}>{r}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </ScrollView>
          <Text style={{ color: color, fontSize: 12, fontWeight: '600', marginBottom: 20 }}>
            {rir === 0 ? '0 rép en réserve — effort maximum' : `${rir} rép${rir > 1 ? 's' : ''} en réserve`}
          </Text>

          {/* Result */}
          {oneRM > 0 ? (
            <>
              <View style={{ backgroundColor: color + '12', borderRadius: 16, padding: 20, marginBottom: 20, borderWidth: 2, borderColor: color + '35', flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <View>
                  <Text style={{ color: theme.muted, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 }}>1RM ESTIMÉ</Text>
                  <Text style={{ color: color, fontSize: 52, fontWeight: '900', lineHeight: 60 }}>{oneRM} <Text style={{ fontSize: 20, color: theme.muted }}>kg</Text></Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ color: theme.text, fontWeight: '700', fontSize: 16 }}>{reps} × {kg} kg</Text>
                  <Text style={{ color: theme.muted, fontSize: 12, marginTop: 4 }}>@ RPE {rpe}</Text>
                </View>
              </View>

              {/* Quick zones */}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                {zones.map(({ label, pct }) => (
                  <View key={label} style={{ backgroundColor: theme.surface, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, borderWidth: 1, borderColor: theme.border }}>
                    <Text style={{ color: theme.muted, fontSize: 10, fontWeight: '700' }}>{label}</Text>
                    <Text style={{ color: theme.text, fontWeight: '800', fontSize: 14 }}>{formatKgFr(oneRM * pct)}</Text>
                  </View>
                ))}
              </View>
            </>
          ) : (
            <View style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 20, alignItems: 'center', borderWidth: 1, borderColor: theme.border }}>
              <Text style={{ color: theme.muted }}>Entre ta charge pour calculer le 1RM</Text>
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const { width: SCREEN_W } = Dimensions.get('window');

type ExerciseWithInfo = ProgramExercise & { exercises?: Exercise };

// What mode is a program exercise?
type ExMode = 'reps' | 'repRange' | 'time' | 'timeRange';
const getExMode = (pe: ProgramExercise): ExMode => {
  if (pe.duration_min && pe.duration_max) return 'timeRange';
  if (pe.duration_seconds) return 'time';
  if (pe.reps_min && pe.reps_max) return 'repRange';
  return 'reps';
};

const needsTimer = (pe: ProgramExercise) => {
  const m = getExMode(pe);
  return m === 'time' || m === 'timeRange';
};

const formatTime = (s: number) => {
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
};

// ── Set tracking ────────────────────────────────────────
interface TrackedSet {
  setNumber: number;
  completed: boolean;
  reps: number | null;
  weight_kg: number | null;
  duration_seconds: number | null;
  rpe: number | null;
  started_at: string | null;
  completed_at: string | null;
  rest_seconds_taken: number | null;
  prescribed_reps: number | null;
  prescribed_weight_kg: number | null;
  prescribed_duration_seconds: number | null;
  prescribed_rest_seconds: number | null;
}

// ── Phases ──────────────────────────────────────────────
type Phase = 'review' | 'exercise' | 'rest' | 'complete';

export default function WorkoutSessionScreen() {
  const { t, tExercise, tMuscle } = useTranslation();
  const currentSession = useWorkoutStore((s) => s.currentSession);
  const workoutExercises = useWorkoutStore((s) => s.currentWorkoutExercises);
  const endSession = useWorkoutStore((s) => s.endSession);
  const exercises = useWorkoutStore((s) => s.exercises);
  const loadExercises = useWorkoutStore((s) => s.loadExercises);
  const startSession = useWorkoutStore((s) => s.startSession);
  const cycleConfig = useWorkoutStore((s) => s.cycleConfig);
  const theme = useThemeStore((s) => s.theme);
  const queryClient = useQueryClient();

  // ── Cycle weight helper ────────────────────────────────
  const getCycledWeight = (baseWeight: number | null): number | null => {
    if (!baseWeight || !cycleConfig) return baseWeight;
    const weekOffset = (cycleConfig.current_cycle_week - 1);
    if (cycleConfig.progression_type === 'increment') {
      return Math.round((baseWeight + weekOffset * cycleConfig.progression_value) * 100) / 100;
    }
    return Math.round(baseWeight * (1 + weekOffset * cycleConfig.progression_value / 100) * 100) / 100;
  };

  const isGuided = workoutExercises.length > 0;
  const enabledPlugins = usePluginRegistry((s) => s.enabledPlugins);
  const hasStretching = enabledPlugins.includes('stretching');
  // P18 (STRE-06) : `Passer` retire la routine par defaut pour la seance en cours (etat local, non persiste).
  const [stretchSkipped, setStretchSkipped] = useState(false);
  // Revue B M9 : cle de la seance pour le lancement automatique de la routine par defaut (une fois par seance).
  const stretchSessionKey = useRef(`session-${Date.now()}`).current;
  const hasHydration = enabledPlugins.includes('hydration');

  // ── Hydration quick-add ────────────────────────────────
  const hydrationStore = useHydrationStore?.();
  const favContainer = hydrationStore?.getFavoriteContainer?.();
  const [waterAdded, setWaterAdded] = useState(0);

  const handleQuickWater = async () => {
    if (!favContainer || !hydrationStore) return;
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const today = localDateKey();
      const { data, error } = await supabase
        .from('ziko_hydration_logs')
        .insert({ user_id: user.id, amount_ml: favContainer.ml, date: today })
        .select('*')
        .single();
      if (error) throw error;
      hydrationStore.addLog(data);
      setWaterAdded((w) => w + favContainer.ml);
      void queryClient.invalidateQueries({ queryKey: ['hydration', 'today'] });
      void resyncRemindersFromDb(supabase, user.id);
    } catch {}
  };

  // ── Session elapsed timer ──────────────────────────────
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval>>(undefined);

  // ── Guided workout state ───────────────────────────────
  const [phase, setPhase] = useState<Phase>('review');
  const [currentExIdx, setCurrentExIdx] = useState(0);
  const [currentSetIdx, setCurrentSetIdx] = useState(0);
  const [trackedSets, setTrackedSets] = useState<Map<number, TrackedSet[]>>(new Map());

  // ── Exercise timer (for timed exercises) ───────────────
  const [exTimer, setExTimer] = useState(0);
  const [exTimerRunning, setExTimerRunning] = useState(false);
  const exTimerRef = useRef<ReturnType<typeof setInterval>>(undefined);

  // ── Rest timer ─────────────────────────────────────────
  const [restTimer, setRestTimer] = useState(0);
  const [restTimerMax, setRestTimerMax] = useState(0);
  const restRef = useRef<ReturnType<typeof setInterval>>(undefined);

  // ── Background correction refs (fix #18 — timer stops in background) ──
  const sessionStartRef = useRef(Date.now());
  const restEndRef = useRef<number | null>(null);
  const elapsedRef = useRef(0);
  const restTimerRef = useRef(0);
  const [soundOn, setSoundOn] = useState(isSoundEnabled());
  const [showRPEModal, setShowRPEModal] = useState(false);

  // ── Editable values for current set ────────────────────
  const [editReps, setEditReps] = useState('');
  const [editWeight, setEditWeight] = useState('');
  const [editSets, setEditSets] = useState('');
  const [editRpe, setEditRpe] = useState<number | null>(null);

  // ── Timing refs for per-set tracking ────────────────────
  const setStartedAtRef = useRef<string | null>(null);
  const lastSetCompletedAtRef = useRef<string | null>(null);
  const exerciseStartedAtRef = useRef<Map<number, string>>(new Map());
  const sessionExerciseIdsRef = useRef<Map<number, string>>(new Map());

  // ── Free workout state (no program) ────────────────────
  const [freeExercises, setFreeExercises] = useState<{ id: string; name: string; name_fr?: string | null; sets: { reps: string; weight: string; completed: boolean }[] }[]>([]);
  const [showPicker, setShowPicker] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // ── Last session weights per exercise ─────────────────
  const [lastSets, setLastSets] = useState<Map<string, { weight_kg: number | null; reps: number | null }[]>>(new Map());

  // Most recent completed sets per exercise (from the latest past session containing it)
  const loadLastSets = async (exerciseIds: string[]) => {
    if (exerciseIds.length === 0) return;
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const { data: sessions } = await supabase
        .from('ziko_workout_sessions')
        .select('id')
        .eq('user_id', user.id)
        .not('ended_at', 'is', null)
        .order('ended_at', { ascending: false })
        .limit(30);
      if (!sessions || sessions.length === 0) return;
      const order = new Map<string, number>(sessions.map((r: { id: string }, i: number) => [r.id, i]));
      const { data: sets } = await supabase
        .from('ziko_session_sets')
        .select('session_id, exercise_id, set_number, weight_kg, reps')
        .in('session_id', sessions.map((r: { id: string }) => r.id))
        .in('exercise_id', exerciseIds)
        .eq('completed', true)
        .order('set_number', { ascending: true });
      if (!sets) return;
      // keep, per exercise, only the sets of its most recent session
      const best = new Map<string, number>();
      for (const r of sets) {
        const rank = order.get(r.session_id) ?? 999;
        if (rank < (best.get(r.exercise_id) ?? 999)) best.set(r.exercise_id, rank);
      }
      const map = new Map<string, { weight_kg: number | null; reps: number | null }[]>();
      for (const r of sets) {
        if ((order.get(r.session_id) ?? 999) !== best.get(r.exercise_id)) continue;
        const arr = map.get(r.exercise_id) ?? [];
        arr.push({ weight_kg: r.weight_kg, reps: r.reps });
        map.set(r.exercise_id, arr);
      }
      setLastSets((prev) => new Map([...prev, ...map]));
    } catch {}
  };

  useEffect(() => {
    if (exercises.length === 0) loadExercises();
    // Start a free session if no guided workout
    if (!isGuided && !currentSession) {
      startSession(undefined, t('workout.quickStart'));
    }
    // Fetch last session sets for guided exercises
    if (isGuided && workoutExercises.length > 0) {
      const exerciseIds = workoutExercises.map((e) => e.exercise_id).filter(Boolean) as string[];
      loadLastSets(exerciseIds);
    }
  }, []);

  // Session clock
  useEffect(() => {
    timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(timerRef.current);
  }, []);

  // Exercise timer
  useEffect(() => {
    if (exTimerRunning) {
      exTimerRef.current = setInterval(() => setExTimer((t) => t + 1), 1000);
    } else {
      clearInterval(exTimerRef.current);
    }
    return () => clearInterval(exTimerRef.current);
  }, [exTimerRunning]);

  // Rest timer countdown
  useEffect(() => {
    if (restTimer > 0) {
      restRef.current = setInterval(() => {
        setRestTimer((t) => {
          if (t <= 1) {
            clearInterval(restRef.current);
            playSound('complete');
            Vibration.vibrate([0, 400, 200, 400]);
            return 0;
          }
          // Countdown beeps for last 3 seconds
          playCountdownBeep(t - 1);
          return t - 1;
        });
      }, 1000);
    }
    return () => clearInterval(restRef.current);
  }, [restTimer > 0]);

  // Keep refs in sync for AppState handler
  useEffect(() => { elapsedRef.current = elapsed; }, [elapsed]);
  useEffect(() => { restTimerRef.current = restTimer; }, [restTimer]);

  // Correct timers when app returns from background (fix #18)
  useEffect(() => {
    sessionStartRef.current = Date.now() - elapsed * 1000;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') {
        sessionStartRef.current = Date.now() - elapsedRef.current * 1000;
        restEndRef.current = restTimerRef.current > 0
          ? Date.now() + restTimerRef.current * 1000
          : null;
      } else if (state === 'active') {
        const newElapsed = Math.round((Date.now() - sessionStartRef.current) / 1000);
        setElapsed(newElapsed);
        if (restEndRef.current !== null) {
          const remaining = Math.max(0, Math.round((restEndRef.current - Date.now()) / 1000));
          setRestTimer(remaining);
          if (remaining === 0) {
            playSound('complete');
            Vibration.vibrate([0, 400, 200, 400]);
            restEndRef.current = null;
          }
        }
      }
    });
    return () => sub.remove();
  }, []);

  // ── Initialize tracked sets from program ───────────────
  useEffect(() => {
    if (!isGuided) return;
    const map = new Map<number, TrackedSet[]>();
    workoutExercises.forEach((pe, idx) => {
      const numSets = pe.sets ?? 3;
      const mode = getExMode(pe);
      const prescribedDuration = mode === 'timeRange' ? pe.duration_max : pe.duration_seconds;
      const cycledWeight = getCycledWeight(pe.weight_kg);
      const sets: TrackedSet[] = Array.from({ length: numSets }, (_, i) => ({
        setNumber: i + 1,
        completed: false,
        reps: pe.reps ?? null,
        weight_kg: cycledWeight,
        duration_seconds: pe.duration_seconds ?? null,
        rpe: null,
        started_at: null,
        completed_at: null,
        rest_seconds_taken: null,
        prescribed_reps: pe.reps ?? pe.reps_min ?? null,
        prescribed_weight_kg: cycledWeight,
        prescribed_duration_seconds: prescribedDuration ?? null,
        prescribed_rest_seconds: pe.rest_seconds ?? null,
      }));
      map.set(idx, sets);
    });
    setTrackedSets(map);
  }, [workoutExercises]);

  // ── Current exercise data ──────────────────────────────
  const currentEx = isGuided ? workoutExercises[currentExIdx] : null;
  const currentExMode = currentEx ? getExMode(currentEx) : 'reps';
  const currentExSets = trackedSets.get(currentExIdx) ?? [];
  const totalExercises = workoutExercises.length;

  // ── Navigation helpers ─────────────────────────────────
  const initSetEdits = useCallback((exIdx: number, setIdx: number) => {
    const pe = workoutExercises[exIdx];
    const sets = trackedSets.get(exIdx) ?? [];
    const s = sets[setIdx];
    if (!pe) return;
    const cycledWeight = getCycledWeight(pe.weight_kg);
    setEditSets(String(sets.length));
    setEditReps(String(s?.reps ?? pe.reps ?? pe.reps_min ?? ''));
    setEditWeight(String(s?.weight_kg ?? cycledWeight ?? ''));
    setExTimer(0);
    setExTimerRunning(false);
  }, [workoutExercises, trackedSets, cycleConfig]);

  const goToExercise = (exIdx: number, setIdx: number = 0) => {
    setCurrentExIdx(exIdx);
    setCurrentSetIdx(setIdx);
    initSetEdits(exIdx, setIdx);
    setEditRpe(null);
    setPhase('exercise');

    // Record set start time
    setStartedAtRef.current = new Date().toISOString();

    // Record exercise start time & create session_exercises row
    if (!exerciseStartedAtRef.current.has(exIdx)) {
      const now = new Date().toISOString();
      exerciseStartedAtRef.current.set(exIdx, now);

      // Insert session_exercises row for this exercise
      const pe = workoutExercises[exIdx];
      if (pe && currentSession) {
        const mode = getExMode(pe);
        supabase.from('ziko_session_exercises').insert({
          session_id: currentSession.id,
          exercise_id: pe.exercise_id,
          program_exercise_id: (pe as any).isPlanned ? null : pe.id,
          order_index: exIdx,
          started_at: now,
          prescribed_sets: pe.sets ?? 3,
          prescribed_reps: pe.reps ?? null,
          prescribed_reps_min: pe.reps_min ?? null,
          prescribed_reps_max: pe.reps_max ?? null,
          prescribed_duration_seconds: pe.duration_seconds ?? null,
          prescribed_duration_min: pe.duration_min ?? null,
          prescribed_duration_max: pe.duration_max ?? null,
          prescribed_rest_seconds: pe.rest_seconds ?? null,
          prescribed_weight_kg: getCycledWeight(pe.weight_kg) ?? null,
          exercise_type: mode,
          sets_planned: (trackedSets.get(exIdx) ?? []).length,
        }).select('id').single().then(({ data }) => {
          if (data) sessionExerciseIdsRef.current.set(exIdx, data.id);
        });
      }
    } else if (setIdx > 0) {
      // Starting a new set within the same exercise
      setStartedAtRef.current = new Date().toISOString();
    }
  };

  const startWorkout = () => {
    if (workoutExercises.length === 0) return;
    goToExercise(0, 0);
  };

  // ── Update number of sets for current exercise ─────────
  const updateSetsCount = (newCount: number) => {
    if (newCount < 1 || newCount > 20) return;
    const pe = workoutExercises[currentExIdx];
    const mode = getExMode(pe);
    const prescribedDuration = mode === 'timeRange' ? pe.duration_max : pe.duration_seconds;
    const cycledWeight = getCycledWeight(pe.weight_kg);
    setTrackedSets((prev) => {
      const map = new Map(prev);
      const existing = map.get(currentExIdx) ?? [];
      if (newCount > existing.length) {
        const extra: TrackedSet[] = Array.from({ length: newCount - existing.length }, (_, i) => ({
          setNumber: existing.length + i + 1,
          completed: false,
          reps: pe.reps ?? null,
          weight_kg: cycledWeight,
          duration_seconds: pe.duration_seconds ?? null,
          rpe: null,
          started_at: null,
          completed_at: null,
          rest_seconds_taken: null,
          prescribed_reps: pe.reps ?? pe.reps_min ?? null,
          prescribed_weight_kg: cycledWeight,
          prescribed_duration_seconds: prescribedDuration ?? null,
          prescribed_rest_seconds: pe.rest_seconds ?? null,
        }));
        map.set(currentExIdx, [...existing, ...extra]);
      } else {
        map.set(currentExIdx, existing.slice(0, newCount));
      }
      return map;
    });
    setEditSets(String(newCount));
  };

  // ── Complete current set ───────────────────────────────
  const completeCurrentSet = async () => {
    if (!currentSession || !currentEx) return;

    const reps = parseInt(editReps) || null;
    const weight = parseFloat(editWeight) || null;
    const duration = needsTimer(currentEx) ? exTimer : null;
    const completedAt = new Date().toISOString();
    const startedAt = setStartedAtRef.current;

    // Calculate actual rest: time between last set completed_at and this set started_at
    let restSecondsTaken: number | null = null;
    if (lastSetCompletedAtRef.current && startedAt) {
      restSecondsTaken = Math.round(
        (new Date(startedAt).getTime() - new Date(lastSetCompletedAtRef.current).getTime()) / 1000
      );
    }

    // Prescribed values from the program exercise
    const mode = getExMode(currentEx);
    const prescribedDuration = mode === 'timeRange' ? currentEx.duration_max : currentEx.duration_seconds;

    await supabase.from('ziko_session_sets').insert({
      session_id: currentSession.id,
      exercise_id: currentEx.exercise_id,
      set_number: currentSetIdx + 1,
      reps,
      weight_kg: weight,
      duration_seconds: duration,
      completed: true,
      rpe: editRpe,
      exercise_order: currentExIdx,
      started_at: startedAt,
      completed_at: completedAt,
      rest_seconds_taken: restSecondsTaken,
      prescribed_reps: currentEx.reps ?? currentEx.reps_min ?? null,
      prescribed_weight_kg: getCycledWeight(currentEx.weight_kg) ?? null,
      prescribed_duration_seconds: prescribedDuration ?? null,
      prescribed_rest_seconds: currentEx.rest_seconds ?? null,
    });

    // Update tracked set in local state
    const updatedSets = new Map(trackedSets);
    const sets = [...(updatedSets.get(currentExIdx) ?? [])];
    sets[currentSetIdx] = {
      ...sets[currentSetIdx],
      completed: true,
      reps,
      weight_kg: weight,
      duration_seconds: duration,
      rpe: editRpe,
      started_at: startedAt,
      completed_at: completedAt,
      rest_seconds_taken: restSecondsTaken,
    };
    updatedSets.set(currentExIdx, sets);
    setTrackedSets(updatedSets);

    // Store completion timestamp for rest calculation
    lastSetCompletedAtRef.current = completedAt;

    setExTimerRunning(false);
    setEditRpe(null);

    const isLastSet = currentSetIdx >= sets.length - 1;
    const isLastExercise = currentExIdx >= totalExercises - 1;

    // Update session_exercises when last set of this exercise is done
    if (isLastSet) {
      const sessionExId = sessionExerciseIdsRef.current.get(currentExIdx);
      if (sessionExId) {
        const exSets = updatedSets.get(currentExIdx) ?? [];
        const completedSets = exSets.filter((s) => s.completed);
        const totalReps = completedSets.reduce((acc, s) => acc + (s.reps ?? 0), 0);
        const totalVol = completedSets.reduce((acc, s) => acc + ((s.reps ?? 0) * (s.weight_kg ?? 0)), 0);
        const totalDur = completedSets.reduce((acc, s) => acc + (s.duration_seconds ?? 0), 0);
        const totalRest = completedSets.reduce((acc, s) => acc + (s.rest_seconds_taken ?? 0), 0);
        const rpeValues = completedSets.map((s) => s.rpe).filter((r): r is number => r !== null);
        const avgRpe = rpeValues.length > 0 ? rpeValues.reduce((a, b) => a + b, 0) / rpeValues.length : null;

        await supabase.from('ziko_session_exercises').update({
          completed_at: completedAt,
          sets_completed: completedSets.length,
          total_reps: totalReps,
          total_volume_kg: totalVol,
          total_duration_seconds: totalDur,
          total_rest_seconds: totalRest,
          avg_rpe: avgRpe,
        }).eq('id', sessionExId);
      }
    }

    if (isLastSet && isLastExercise) {
      setPhase('complete');
      return;
    }

    const restSec = currentEx.rest_seconds ?? 60;
    setRestTimerMax(restSec);
    setRestTimer(restSec);
    setPhase('rest');
    playSound('rest');
  };

  // ── Skip / advance after rest ──────────────────────────
  const advanceAfterRest = useCallback(() => {
    const sets = trackedSets.get(currentExIdx) ?? [];
    const isLastSet = currentSetIdx >= sets.length - 1;

    // Record new set start time (after rest)
    setStartedAtRef.current = new Date().toISOString();

    if (isLastSet) {
      const nextEx = currentExIdx + 1;
      if (nextEx < totalExercises) {
        goToExercise(nextEx, 0);
      } else {
        setPhase('complete');
      }
    } else {
      const nextSet = currentSetIdx + 1;
      setCurrentSetIdx(nextSet);
      initSetEdits(currentExIdx, nextSet);
      setEditRpe(null);
      setPhase('exercise');
    }
  }, [currentExIdx, currentSetIdx, trackedSets, totalExercises]);

  const skipRest = () => {
    setRestTimer(0);
    advanceAfterRest();
  };

  // Auto-advance when rest timer finishes
  useEffect(() => {
    if (restTimer === 0 && phase === 'rest') {
      advanceAfterRest();
    }
  }, [restTimer, phase]);

  // ── Save all stats and close ────────────────────────────
  const saveSessionStats = async () => {
    if (!currentSession) return;

    let totalSetsCount = 0;
    let totalRepsCount = 0;
    let totalVolume = 0;
    let totalRestSec = 0;
    let totalDurationActiveSec = 0;
    let exercisesCount = 0;

    if (isGuided) {
      trackedSets.forEach((sets) => {
        const completedSets = sets.filter((s) => s.completed);
        if (completedSets.length > 0) exercisesCount++;
        completedSets.forEach((s) => {
          totalSetsCount++;
          totalRepsCount += s.reps ?? 0;
          totalVolume += (s.reps ?? 0) * (s.weight_kg ?? 0);
          totalRestSec += s.rest_seconds_taken ?? 0;
          if (s.started_at && s.completed_at) {
            totalDurationActiveSec += Math.round(
              (new Date(s.completed_at).getTime() - new Date(s.started_at).getTime()) / 1000
            );
          }
        });
      });
    } else {
      for (const ex of freeExercises) {
        const completedSets = ex.sets.filter((s) => s.completed);
        if (completedSets.length > 0) exercisesCount++;
        completedSets.forEach((s) => {
          totalSetsCount++;
          const reps = parseInt(s.reps) || 0;
          const weight = parseFloat(s.weight) || 0;
          totalRepsCount += reps;
          totalVolume += reps * weight;
        });
      }
    }

    // Resolve program_id from the workout
    let programId: string | null = null;
    if (currentSession.program_workout_id) {
      const { data: pw } = await supabase
        .from('ziko_program_workouts')
        .select('program_id')
        .eq('id', currentSession.program_workout_id)
        .single();
      if (pw) programId = pw.program_id;
    }

    await writeSessionTotals(supabase, currentSession.id, {
      ended_at: new Date().toISOString(),
      total_volume_kg: totalVolume,
      total_sets: totalSetsCount,
      total_reps: totalRepsCount,
      total_exercises: exercisesCount,
      total_rest_seconds: totalRestSec,
      total_duration_active_seconds: totalDurationActiveSec,
      day_of_week: new Date().getDay() || 7,
      program_id: programId,
    });

    await endSession();
  };

  // ── Build completed session for summary ───────────────
  const buildCompletedSession = (): CompletedSession => {
    const started = currentSession?.started_at ? new Date(currentSession.started_at).getTime() : Date.now();
    const durationSeconds = Math.round((Date.now() - started) / 1000);

    const exercises = isGuided
      ? workoutExercises.map((we, idx) => {
          const sets = (trackedSets.get(idx) ?? []).filter((s) => s.completed);
          const totalVolume = sets.reduce((acc, s) => acc + (s.reps ?? 0) * (s.weight_kg ?? 0), 0);
          const best = sets.reduce((best, s) => ((s.weight_kg ?? 0) > (best.weight_kg ?? 0) ? s : best), sets[0] ?? {} as TrackedSet);
          return {
            name: (we as any).exercises?.name_fr ?? (we as any).exercises?.name ?? 'Exercice',
            sets: sets.map((s) => ({ reps: s.reps, weight: s.weight_kg })),
            totalVolume,
            bestSetLabel: best?.reps ? `${best.reps} × ${best.weight_kg ?? 0}kg` : undefined,
          };
        })
      : freeExercises.map((ex) => {
          const completed = ex.sets.filter((s) => s.completed);
          const totalVolume = completed.reduce((acc, s) => acc + (parseInt(s.reps) || 0) * (parseFloat(s.weight) || 0), 0);
          const best = completed.reduce((b, s) => (parseFloat(s.weight) > parseFloat(b.weight ?? '0') ? s : b), completed[0] ?? { reps: '', weight: '' });
          return {
            name: ex.name_fr ?? ex.name,
            sets: completed.map((s) => ({ reps: parseInt(s.reps) || undefined, weight: parseFloat(s.weight) || undefined })),
            totalVolume,
            bestSetLabel: best?.reps ? `${best.reps} × ${best.weight}kg` : undefined,
          };
        });

    return {
      id: currentSession?.id ?? '',
      durationSeconds,
      exercises,
    };
  };

  // ── End session ────────────────────────────────────────
  // TRAIN-03 (D-02): a session with no validated set is neither saved nor counted.
  const countCompletedSets = (): number => {
    if (isGuided) {
      let n = 0;
      trackedSets.forEach((sets) => { n += sets.filter((x) => x.completed).length; });
      return n;
    }
    return freeExercises.reduce((acc, ex) => acc + ex.sets.filter((x) => x.completed).length, 0);
  };

  const discardEmptySession = async () => {
    await useWorkoutStore.getState().discardSession();
    showAlert('Séance non enregistrée', "Aucune série validée : cette séance n'a pas été enregistrée.");
    router.replace('/(app)/workout');
  };

  const handleEndSession = () => {
    const empty = !shouldPersistSession(countCompletedSets());
    showAlert(
      t('workout.endWorkout'),
      empty ? "Aucune série n'a été validée : la séance ne sera pas enregistrée." : t('workout.endWorkoutConfirm'),
      [
        { text: t('general.cancel'), style: 'cancel' },
        {
          text: t('workout.finish'), onPress: async () => {
            if (empty) { await discardEmptySession(); return; }
            await handleFinish();
          },
        },
      ],
    );
  };

  // Returns true when the session was saved (and we navigated to the summary), false otherwise.
  const handleFinish = async (): Promise<boolean> => {
    if (!shouldPersistSession(countCompletedSets())) { await discardEmptySession(); return false; }
    const completed = buildCompletedSession();
    // Never swallow a failed totals write: without totals the session is lost (TRAIN-03 filter).
    const saved = await saveWithRetry(saveSessionStats);
    if (!saved) {
      showAlert(
        'Séance non enregistrée',
        "Impossible de sauvegarder la séance. Vérifie ta connexion puis appuie de nouveau sur Terminer : tes séries sont conservées.",
      );
      return false;
    }
    try { await awardWorkoutXP(supabase, currentSession!.id); } catch {}
    void invalidateHomeQueries(queryClient);
    useWorkoutStore.getState().setLastCompletedSession(completed);
    router.replace('/(app)/workout/summary');
    return true;
  };

  // ── Exercise description ───────────────────────────────
  const describeExercise = (pe: ExerciseWithInfo) => {
    const mode = getExMode(pe);
    const parts: string[] = [];
    parts.push(frCount(pe.sets ?? 3, 'série', 'séries'));
    if (mode === 'reps') parts.push(`${pe.reps ?? '?'} rép.`);
    else if (mode === 'repRange') parts.push(`${pe.reps_min}-${pe.reps_max} rép.`);
    else if (mode === 'time') parts.push(`${pe.duration_seconds}s`);
    else if (mode === 'timeRange') parts.push(`${pe.duration_min}-${pe.duration_max}s`);
    if (pe.weight_kg) parts.push(`@ ${pe.weight_kg}kg`);
    if (pe.rest_seconds) parts.push(`${pe.rest_seconds}s de repos`);
    return parts.join(' · ');
  };

  // ── Free workout helpers ───────────────────────────────
  const addFreeExercise = (ex: { id: string; name: string; name_fr?: string | null }) => {
    setFreeExercises((prev) => [...prev, { id: ex.id, name: ex.name, name_fr: ex.name_fr, sets: [{ reps: '', weight: '', completed: false }] }]);
    setShowPicker(false);
    loadLastSets([ex.id]);
  };
  const addFreeSet = (exIdx: number) => {
    setFreeExercises((prev) => {
      const u = [...prev];
      u[exIdx] = { ...u[exIdx], sets: [...u[exIdx].sets, { reps: '', weight: '', completed: false }] };
      return u;
    });
  };
  const updateFreeSet = (exIdx: number, setIdx: number, field: 'reps' | 'weight', value: string) => {
    setFreeExercises((prev) => {
      const u = [...prev];
      const sets = [...u[exIdx].sets];
      sets[setIdx] = { ...sets[setIdx], [field]: value };
      u[exIdx] = { ...u[exIdx], sets };
      return u;
    });
  };
  const completeFreeSet = async (exIdx: number, setIdx: number) => {
    if (!currentSession) return;
    const ex = freeExercises[exIdx];
    const s = ex.sets[setIdx];
    const now = new Date().toISOString();
    await supabase.from('ziko_session_sets').insert({
      session_id: currentSession.id,
      exercise_id: ex.id,
      set_number: setIdx + 1,
      reps: parseInt(s.reps) || null,
      weight_kg: parseFloat(s.weight) || null,
      completed: true,
      exercise_order: exIdx,
      started_at: now,
      completed_at: now,
    });
    setFreeExercises((prev) => {
      const u = [...prev];
      const sets = [...u[exIdx].sets];
      sets[setIdx] = { ...sets[setIdx], completed: true };
      u[exIdx] = { ...u[exIdx], sets };
      return u;
    });
  };

  const filteredExercises = exercises.filter((e) =>
    e.name.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  // ═══════════════════════════════════════════════════════
  // GUIDED WORKOUT
  // ═══════════════════════════════════════════════════════

  if (isGuided) {
    // ── REVIEW PHASE ─────────────────────────────────────
    if (phase === 'review') {
      return (
        <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 20, paddingBottom: 12 }}>
            <TouchableOpacity onPress={() => router.back()} style={{ marginRight: 12 }}>
              <Ionicons name="chevron-back" size={24} color={theme.muted} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 20 }}>
                {currentSession?.name ?? 'Séance'}
              </Text>
              <Text style={{ color: theme.muted, fontSize: 13 }}>{totalExercises} exercice{totalExercises > 1 ? 's' : ''}</Text>
            </View>
          </View>

          <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 8, paddingBottom: 120 }}>
            {hasStretching && (
              <DefaultStretchingCard supabase={supabase} skipped={stretchSkipped} onSkip={() => setStretchSkipped(true)} sessionKey={stretchSessionKey} />
            )}
            <Text style={{ color: theme.muted, fontSize: 13, fontWeight: '600', marginBottom: 16, textTransform: 'uppercase', letterSpacing: 1 }}>
              Aperçu du programme
            </Text>

            {workoutExercises.map((pe, idx) => (
              <MotiView
                key={pe.id}
                from={{ opacity: 0, translateY: 10 }}
                animate={{ opacity: 1, translateY: 0 }}
                transition={{ type: 'timing', duration: 300, delay: idx * 60 }}
              >
                <View style={{
                  backgroundColor: theme.surface, borderRadius: 16, padding: 16, marginBottom: 10,
                  borderWidth: 1, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 14,
                }}>
                  <View style={{
                    width: 40, height: 40, borderRadius: 12, backgroundColor: theme.primary + '18',
                    alignItems: 'center', justifyContent: 'center',
                  }}>
                    <Text style={{ color: theme.primary, fontWeight: '800', fontSize: 16 }}>{idx + 1}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15 }}>
                      {tExercise(pe.exercises?.name ?? 'Exercice', pe.exercises?.name_fr)}
                    </Text>
                    <Text style={{ color: theme.muted, fontSize: 12, marginTop: 3 }}>
                      {describeExercise(pe)}
                    </Text>
                    {(pe.exercises as any)?.instructions ? (
                      <Text style={{ color: theme.muted, fontSize: 11, marginTop: 4, fontStyle: 'italic' }} numberOfLines={2}>
                        {(pe.exercises as any).instructions_fr ?? (pe.exercises as any).instructions}
                      </Text>
                    ) : null}
                    {pe.notes ? (
                      <Text style={{ color: theme.primary, fontSize: 11, marginTop: 3, fontStyle: 'italic' }}>
                        {pe.notes}
                      </Text>
                    ) : null}
                  </View>
                  {needsTimer(pe) && (
                    <Ionicons name="timer-outline" size={18} color={theme.primary} />
                  )}
                </View>
              </MotiView>
            ))}
          </ScrollView>

          <View style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: 20, paddingBottom: 36, backgroundColor: theme.background }}>
            <TouchableOpacity onPress={startWorkout}
              style={{ backgroundColor: theme.primary, borderRadius: 16, paddingVertical: 18, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 }}>
              <Ionicons name="play" size={20} color="#fff" />
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 17 }}>Démarrer la séance</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      );
    }

    // ── EXERCISE PHASE ───────────────────────────────────
    if (phase === 'exercise' && currentEx) {
      const mode = currentExMode;
      const isTimedEx = needsTimer(currentEx);
      const allSets = trackedSets.get(currentExIdx) ?? [];

      const timeMin = currentEx.duration_min ?? currentEx.duration_seconds ?? 0;
      const timeMax = currentEx.duration_max ?? currentEx.duration_seconds ?? 0;
      const timerTarget = mode === 'timeRange' ? (currentEx.duration_max ?? 0) : (currentEx.duration_seconds ?? 0);
      const timerProgress = timerTarget > 0 ? Math.min(exTimer / timerTarget, 1) : 0;
      const hitMin = mode === 'timeRange' && exTimer >= (currentEx.duration_min ?? 0);
      const hitMax = mode === 'timeRange' && exTimer >= (currentEx.duration_max ?? 0);

      return (
        <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
          {/* Header */}
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 20, paddingBottom: 8 }}>
            <TouchableOpacity onPress={handleEndSession} style={{ marginRight: 12 }}>
              <Ionicons name="chevron-back" size={24} color={theme.muted} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.muted, fontSize: 12 }}>
                Exercice {currentExIdx + 1}/{totalExercises} · Série {currentSetIdx + 1}/{allSets.length}
              </Text>
              <Text style={{ color: theme.primary, fontSize: 13, fontWeight: '600' }}>{formatTime(elapsed)}</Text>
            </View>
            <TouchableOpacity onPress={handleEndSession}
              style={{ backgroundColor: theme.danger + '22', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 }}>
              <Text style={{ color: theme.danger, fontWeight: '600', fontSize: 13 }}>Terminer</Text>
            </TouchableOpacity>
            {hasHydration && favContainer && (
              <TouchableOpacity onPress={handleQuickWater}
                style={{ backgroundColor: theme.info + '22', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginLeft: 8, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <Ionicons name="water-outline" size={16} color={theme.primary} />
                <Text style={{ color: theme.info, fontWeight: '600', fontSize: 13 }}>
                  {waterAdded > 0 ? `${waterAdded}ml` : `${favContainer.ml}ml`}
                </Text>
              </TouchableOpacity>
            )}
          </View>

          <ScrollView contentContainerStyle={{ padding: 20, paddingBottom: 140 }}>
            {/* Exercise name */}
            <MotiView
              from={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ type: 'spring' }}
            >
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 24, textAlign: 'center', marginBottom: 4 }}>
                {tExercise(currentEx.exercises?.name ?? 'Exercice', currentEx.exercises?.name_fr)}
              </Text>
              {(currentEx.exercises as any)?.instructions ? (
                <Text style={{ color: theme.muted, fontSize: 12, textAlign: 'center', marginBottom: 4, fontStyle: 'italic' }} numberOfLines={2}>
                  {(currentEx.exercises as any).instructions_fr ?? (currentEx.exercises as any).instructions}
                </Text>
              ) : null}
              {currentEx.notes ? (
                <Text style={{ color: theme.primary, fontSize: 12, textAlign: 'center', marginBottom: 8, fontStyle: 'italic' }}>
                  {currentEx.notes}
                </Text>
              ) : null}
            </MotiView>

            {/* Timer display for timed exercises */}
            {isTimedEx && (
              <MotiView
                from={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ type: 'spring', delay: 100 }}
                style={{ alignItems: 'center', marginVertical: 20 }}
              >
                <View style={{
                  width: 200, height: 200, borderRadius: 100,
                  borderWidth: 8,
                  borderColor: hitMax ? theme.success : hitMin ? theme.primary : theme.border,
                  alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surface,
                }}>
                  <Text style={{
                    fontSize: 42, fontWeight: '800',
                    color: hitMax ? theme.success : hitMin ? theme.primary : theme.text,
                  }}>
                    {formatTime(exTimer)}
                  </Text>
                  {mode === 'timeRange' ? (
                    <View style={{ alignItems: 'center', marginTop: 4 }}>
                      {!hitMin && (
                        <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '600' }}>
                          Min: {formatTime(currentEx.duration_min ?? 0)}
                        </Text>
                      )}
                      {hitMin && !hitMax && (
                        <Text style={{ color: theme.success, fontSize: 12, fontWeight: '600' }}>
                          Minimum atteint. Objectif : {formatTime(currentEx.duration_max ?? 0)}
                        </Text>
                      )}
                      {hitMax && (
                        <Text style={{ color: theme.success, fontSize: 12, fontWeight: '700' }}>
                          Objectif atteint
                        </Text>
                      )}
                    </View>
                  ) : (
                    <Text style={{ color: theme.muted, fontSize: 12, marginTop: 4 }}>
                      Objectif : {formatTime(currentEx.duration_seconds ?? 0)}
                    </Text>
                  )}
                </View>

                {/* Time range progress bar */}
                {mode === 'timeRange' && (
                  <View style={{ width: SCREEN_W - 80, marginTop: 16 }}>
                    <View style={{ height: 8, backgroundColor: theme.border, borderRadius: 4 }}>
                      {timeMax > 0 && (
                        <View style={{
                          position: 'absolute', left: `${(timeMin / timeMax) * 100}%`,
                          top: -3, width: 2, height: 14, backgroundColor: theme.primary, borderRadius: 1,
                        }} />
                      )}
                      <View style={{
                        height: 8, borderRadius: 4,
                        backgroundColor: hitMin ? theme.success : theme.primary,
                        width: `${Math.min(timerProgress * 100, 100)}%`,
                      }} />
                    </View>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
                      <Text style={{ color: theme.muted, fontSize: 10 }}>0s</Text>
                      <Text style={{ color: theme.primary, fontSize: 10, fontWeight: '600' }}>min {timeMin}s</Text>
                      <Text style={{ color: theme.success, fontSize: 10, fontWeight: '600' }}>max {timeMax}s</Text>
                    </View>
                  </View>
                )}

                {/* Timer controls */}
                <View style={{ flexDirection: 'row', gap: 16, marginTop: 20 }}>
                  {!exTimerRunning ? (
                    <TouchableOpacity onPress={() => setExTimerRunning(true)}
                      style={{ backgroundColor: theme.primary, borderRadius: 16, paddingHorizontal: 32, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="play" size={18} color="#fff" />
                      <Text style={{ color: '#fff', fontWeight: '700', fontSize: 15 }}>
                        {exTimer > 0 ? 'Reprendre' : 'Lancer le minuteur'}
                      </Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity onPress={() => setExTimerRunning(false)}
                      style={{ backgroundColor: theme.danger + '22', borderRadius: 16, paddingHorizontal: 32, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="pause" size={18} color={theme.danger} />
                      <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 15 }}>Pause</Text>
                    </TouchableOpacity>
                  )}
                  {exTimer > 0 && (
                    <TouchableOpacity onPress={() => { setExTimer(0); setExTimerRunning(false); }}
                      style={{ backgroundColor: theme.border, borderRadius: 16, padding: 14 }}>
                      <Ionicons name="refresh" size={18} color={theme.muted} />
                    </TouchableOpacity>
                  )}
                </View>
              </MotiView>
            )}

            {/* Reps / Rep range display */}
            {!isTimedEx && (
              <MotiView
                from={{ opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ type: 'spring', delay: 100 }}
                style={{ alignItems: 'center', marginVertical: 20 }}
              >
                <View style={{
                  width: 200, height: 200, borderRadius: 100,
                  borderWidth: 8, borderColor: theme.primary,
                  alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surface,
                }}>
                  {mode === 'repRange' ? (
                    <>
                      <Text style={{ color: theme.muted, fontSize: 13, fontWeight: '600' }}>OBJECTIF</Text>
                      <Text style={{ fontSize: 40, fontWeight: '800', color: theme.text }}>
                        {currentEx.reps_min}-{currentEx.reps_max}
                      </Text>
                      <Text style={{ color: theme.muted, fontSize: 13 }}>rép.</Text>
                    </>
                  ) : (
                    <>
                      <Text style={{ color: theme.muted, fontSize: 13, fontWeight: '600' }}>OBJECTIF</Text>
                      <Text style={{ fontSize: 48, fontWeight: '800', color: theme.text }}>
                        {currentEx.reps ?? '?'}
                      </Text>
                      <Text style={{ color: theme.muted, fontSize: 13 }}>rép.</Text>
                    </>
                  )}
                </View>
              </MotiView>
            )}

            {/* Editable fields */}
            <View style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: theme.border, marginBottom: 16 }}>
              {/* Sets count */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                <Text style={{ color: theme.muted, fontSize: 13, fontWeight: '600' }}>Séries</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <TouchableOpacity onPress={() => updateSetsCount(allSets.length - 1)}
                    style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: theme.background, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="remove" size={16} color={theme.muted} />
                  </TouchableOpacity>
                  <Text style={{ color: theme.text, fontWeight: '700', fontSize: 18, minWidth: 24, textAlign: 'center' }}>{allSets.length}</Text>
                  <TouchableOpacity onPress={() => updateSetsCount(allSets.length + 1)}
                    style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: theme.background, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="add" size={16} color={theme.muted} />
                  </TouchableOpacity>
                </View>
              </View>

              {/* Reps (only for non-timed) */}
              {!isTimedEx && (
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                  <Text style={{ color: theme.muted, fontSize: 13, fontWeight: '600' }}>
                    {mode === 'repRange' ? `Répétitions effectuées (${currentEx.reps_min}-${currentEx.reps_max})` : 'Répétitions effectuées'}
                  </Text>
                  <TextInput
                    value={editReps}
                    onChangeText={setEditReps}
                    keyboardType="number-pad"
                    placeholder={String(currentEx.reps ?? currentEx.reps_min ?? '10')}
                    placeholderTextColor={theme.muted}
                    style={{
                      backgroundColor: theme.background, borderRadius: 10, borderWidth: 1, borderColor: theme.border,
                      paddingHorizontal: 16, paddingVertical: 10, color: theme.text, fontWeight: '700',
                      fontSize: 18, width: 80, textAlign: 'center',
                    }}
                  />
                </View>
              )}

              {/* Weight */}
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                <View>
                  <Text style={{ color: theme.muted, fontSize: 13, fontWeight: '600' }}>Poids (kg)</Text>
                  {cycleConfig && currentEx.weight_kg && getCycledWeight(currentEx.weight_kg) !== currentEx.weight_kg && (
                    <Text style={{ color: theme.primary, fontSize: 10, marginTop: 1 }}>
                      {t('workout.cycleWeekLabel', { current: String(cycleConfig.current_cycle_week), total: String(cycleConfig.cycle_weeks) })} · {t('workout.baseWeight')}: {currentEx.weight_kg}kg
                    </Text>
                  )}
                  {(() => {
                    const prev = lastSets.get(currentEx.exercise_id ?? '');
                    const setData = prev?.[currentSetIdx] ?? prev?.[prev.length - 1];
                    if (!setData) return null;
                    const parts: string[] = [];
                    if (setData.weight_kg != null) parts.push(`${setData.weight_kg}kg`);
                    if (setData.reps != null) parts.push(`×${setData.reps}`);
                    if (parts.length === 0) return null;
                    return (
                      <Text style={{ color: theme.muted, fontSize: 10, marginTop: 1 }}>
                        Dernière: {parts.join(' ')}
                      </Text>
                    );
                  })()}
                </View>
                <TextInput
                  value={editWeight}
                  onChangeText={setEditWeight}
                  keyboardType="decimal-pad"
                  placeholder={String(getCycledWeight(currentEx.weight_kg) ?? '0')}
                  placeholderTextColor={theme.muted}
                  style={{
                    backgroundColor: theme.background, borderRadius: 10, borderWidth: 1, borderColor: theme.border,
                    paddingHorizontal: 16, paddingVertical: 10, color: theme.text, fontWeight: '700',
                    fontSize: 18, width: 80, textAlign: 'center',
                  }}
                />
              </View>
            </View>

            {/* Sets overview dots */}
            <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 8, marginBottom: 16 }}>
              {allSets.map((s, i) => (
                <TouchableOpacity key={i} onPress={() => { if (!s.completed) { setCurrentSetIdx(i); initSetEdits(currentExIdx, i); } }}>
                  <View style={{
                    width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: s.completed ? theme.success : i === currentSetIdx ? theme.primary : theme.border,
                  }}>
                    {s.completed ? (
                      <Ionicons name="checkmark" size={16} color="#fff" />
                    ) : (
                      <Text style={{ color: i === currentSetIdx ? '#fff' : theme.muted, fontWeight: '700', fontSize: 13 }}>{i + 1}</Text>
                    )}
                  </View>
                </TouchableOpacity>
              ))}
            </View>

            {/* Exercise navigation */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
              <TouchableOpacity
                disabled={currentExIdx === 0}
                onPress={() => goToExercise(currentExIdx - 1, 0)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 4, opacity: currentExIdx === 0 ? 0.3 : 1 }}
              >
                <Ionicons name="chevron-back" size={16} color={theme.muted} />
                <Text style={{ color: theme.muted, fontSize: 13 }}>Exercice précédent</Text>
              </TouchableOpacity>
              <TouchableOpacity
                disabled={currentExIdx >= totalExercises - 1}
                onPress={() => goToExercise(currentExIdx + 1, 0)}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 4, opacity: currentExIdx >= totalExercises - 1 ? 0.3 : 1 }}
              >
                <Text style={{ color: theme.muted, fontSize: 13 }}>Exercice suivant</Text>
                <Ionicons name="chevron-forward" size={16} color={theme.muted} />
              </TouchableOpacity>
            </View>

            {/* RPE selector */}
            <View style={{ marginTop: 16 }}>
              <Text style={{ color: theme.muted, fontSize: 12, fontWeight: '600', marginBottom: 8, textAlign: 'center' }}>
                RPE (Perceived Effort)
              </Text>
              <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 4, flexWrap: 'wrap' }}>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => {
                  const selected = editRpe === val;
                  const rpeColor = val <= 3 ? theme.success : val <= 6 ? theme.warn : val <= 8 ? theme.warn : theme.danger;
                  return (
                    <TouchableOpacity key={val} onPress={() => setEditRpe(selected ? null : val)}
                      style={{
                        width: 30, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center',
                        backgroundColor: selected ? rpeColor : theme.background,
                        borderWidth: 1, borderColor: selected ? rpeColor : theme.border,
                      }}>
                      <Text style={{ color: selected ? '#fff' : theme.muted, fontWeight: '700', fontSize: 12 }}>{val}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          </ScrollView>

          {/* Complete set button */}
          <View style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: 20, paddingBottom: 36, backgroundColor: theme.background }}>
            <TouchableOpacity onPress={completeCurrentSet}
              disabled={isTimedEx && !exTimerRunning && exTimer === 0}
              style={{
                backgroundColor: (isTimedEx && !exTimerRunning && exTimer === 0) ? theme.border : theme.success,
                borderRadius: 16, paddingVertical: 18, alignItems: 'center',
                flexDirection: 'row', justifyContent: 'center', gap: 8,
              }}>
              <Ionicons name="checkmark-circle" size={20} color="#fff" />
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 17 }}>
                Valider la série {currentSetIdx + 1}
              </Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      );
    }

    // ── REST PHASE ───────────────────────────────────────
    if (phase === 'rest') {
      const restProgress = restTimerMax > 0 ? (restTimerMax - restTimer) / restTimerMax : 0;
      const sets = trackedSets.get(currentExIdx) ?? [];
      const isLastSet = currentSetIdx >= sets.length - 1;
      const nextExIdx = isLastSet ? currentExIdx + 1 : currentExIdx;
      const nextSetIdx = isLastSet ? 0 : currentSetIdx + 1;
      const nextEx = workoutExercises[nextExIdx];
      const nextLabel = isLastSet
        ? `Suivant : ${tExercise(nextEx?.exercises?.name ?? 'Exercice', nextEx?.exercises?.name_fr)}`
        : `Suivant : série ${nextSetIdx + 1}`;

      return (
        <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
          <RPEModal visible={showRPEModal} onClose={() => setShowRPEModal(false)} theme={theme} />
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 }}>
            <MotiView
              from={{ scale: 0.8, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: 'spring' }}
            >
              <Text style={{ color: theme.muted, fontSize: 14, fontWeight: '600', textAlign: 'center', marginBottom: 20, textTransform: 'uppercase', letterSpacing: 1 }}>
                Temps de repos
              </Text>

              <View style={{
                width: 220, height: 220, borderRadius: 110,
                borderWidth: 10, borderColor: theme.primary,
                alignItems: 'center', justifyContent: 'center', backgroundColor: theme.surface,
                alignSelf: 'center',
              }}>
                <Text style={{ fontSize: 52, fontWeight: '800', color: theme.text }}>
                  {formatTime(restTimer)}
                </Text>
                <Text style={{ color: theme.muted, fontSize: 13, marginTop: 4 }}>
                  / {formatTime(restTimerMax)}
                </Text>
              </View>

              {/* Progress bar */}
              <View style={{ width: SCREEN_W - 80, height: 6, backgroundColor: theme.border, borderRadius: 3, marginTop: 24, alignSelf: 'center' }}>
                <View
                  style={{ height: 6, borderRadius: 3, backgroundColor: theme.primary, width: `${restProgress * 100}%` }}
                />
              </View>

              <Text style={{ color: theme.muted, fontSize: 14, textAlign: 'center', marginTop: 24 }}>
                {nextLabel}
              </Text>

              <View style={{ flexDirection: 'row', gap: 16, marginTop: 24, justifyContent: 'center' }}>
                <TouchableOpacity onPress={() => setRestTimer((t) => Math.max(0, t - 15))}
                  style={{ backgroundColor: theme.background, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, borderWidth: 1, borderColor: theme.border }}>
                  <Text style={{ color: theme.muted, fontWeight: '600', fontSize: 13 }}>-15s</Text>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => { const next = !soundOn; setSoundOn(next); setSoundEnabled(next); }}
                  style={{ backgroundColor: theme.background, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, borderWidth: 1, borderColor: soundOn ? theme.primary + '22' : theme.border }}>
                  <Ionicons name={soundOn ? 'volume-high' : 'volume-mute'} size={18} color={soundOn ? theme.primary : theme.muted} />
                </TouchableOpacity>
                {hasHydration && favContainer && (
                  <TouchableOpacity onPress={handleQuickWater}
                    style={{ backgroundColor: theme.info + '18', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, borderWidth: 1, borderColor: theme.info + '44', flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="water-outline" size={18} color={theme.primary} />
                    <Text style={{ color: theme.info, fontWeight: '600', fontSize: 13 }}>{favContainer.ml}ml</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity onPress={() => setRestTimer((t) => t + 15)}
                  style={{ backgroundColor: theme.background, borderRadius: 12, paddingHorizontal: 16, paddingVertical: 10, borderWidth: 1, borderColor: theme.border }}>
                  <Text style={{ color: theme.muted, fontWeight: '600', fontSize: 13 }}>+15s</Text>
                </TouchableOpacity>
              </View>

              {/* RPE Calculator shortcut */}
              <TouchableOpacity
                onPress={() => setShowRPEModal(true)}
                style={{
                  marginTop: 20, backgroundColor: theme.violet + '15', borderRadius: 14,
                  paddingVertical: 12, paddingHorizontal: 20,
                  borderWidth: 1, borderColor: theme.violet + '40',
                  flexDirection: 'row', alignItems: 'center', gap: 8, justifyContent: 'center',
                }}
              >
                <Ionicons name="calculator-outline" size={20} color={theme.violet} />
                <Text style={{ color: theme.violet, fontWeight: '700', fontSize: 14 }}>Calculateur RPE / 1RM</Text>
              </TouchableOpacity>
            </MotiView>
          </View>

          <View style={{ padding: 20, paddingBottom: 36 }}>
            <TouchableOpacity onPress={skipRest}
              style={{ backgroundColor: theme.primary, borderRadius: 16, paddingVertical: 18, alignItems: 'center' }}>
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 17 }}>Passer le repos</Text>
            </TouchableOpacity>
          </View>
          <RestTimer
            visible={true}
            remaining={restTimer}
            duration={restTimerMax}
            nextLabel={nextLabel}
            onSkip={skipRest}
            onClose={skipRest}
            onAdjust={(delta) => setRestTimer((t) => Math.max(0, t + delta))}
          />
        </SafeAreaView>
      );
    }

    // ── COMPLETE PHASE ───────────────────────────────────
    if (phase === 'complete') {
      let totalSetsCount = 0;
      let totalRepsCount = 0;
      let totalVolume = 0;
      let totalRestSec = 0;
      trackedSets.forEach((sets) => {
        sets.forEach((s) => {
          if (s.completed) {
            totalSetsCount++;
            totalRepsCount += s.reps ?? 0;
            totalVolume += (s.reps ?? 0) * (s.weight_kg ?? 0);
            totalRestSec += s.rest_seconds_taken ?? 0;
          }
        });
      });

      return (
        <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
          <ScrollView contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 20, paddingBottom: 120 }}>
            <MotiView
              from={{ scale: 0.5, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ type: 'spring', damping: 12 }}
            >
              <View style={{ alignItems: 'center' }}><Ionicons name="trophy-outline" size={64} color={theme.primary} /></View>
              <Text style={{ color: theme.text, fontWeight: '800', fontSize: 28, textAlign: 'center', marginTop: 16 }}>
                {t('workout.complete')}
              </Text>
              <Text style={{ color: theme.muted, fontSize: 15, textAlign: 'center', marginTop: 8 }}>
                {t('workout.completeDesc')}
              </Text>

              <View style={{ flexDirection: 'row', gap: 12, marginTop: 32, justifyContent: 'center', flexWrap: 'wrap' }}>
                <View style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: theme.border, alignItems: 'center', minWidth: 80 }}>
                  <Ionicons name="time-outline" size={20} color={theme.primary} />
                  <Text style={{ color: theme.text, fontWeight: '800', fontSize: 18, marginTop: 6 }}>{formatTime(elapsed)}</Text>
                  <Text style={{ color: theme.muted, fontSize: 10, marginTop: 2 }}>{t('workout.duration')}</Text>
                </View>
                <View style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: theme.border, alignItems: 'center', minWidth: 80 }}>
                  <Ionicons name="checkmark-done-outline" size={20} color={theme.success} />
                  <Text style={{ color: theme.text, fontWeight: '800', fontSize: 18, marginTop: 6 }}>{totalSetsCount}</Text>
                  <Text style={{ color: theme.muted, fontSize: 10, marginTop: 2 }}>{t('workout.sets')}</Text>
                </View>
                <View style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: theme.border, alignItems: 'center', minWidth: 80 }}>
                  <Ionicons name="fitness-outline" size={20} color={theme.primary} />
                  <Text style={{ color: theme.text, fontWeight: '800', fontSize: 18, marginTop: 6 }}>{totalRepsCount}</Text>
                  <Text style={{ color: theme.muted, fontSize: 10, marginTop: 2 }}>{t('workout.reps')}</Text>
                </View>
                <View style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: theme.border, alignItems: 'center', minWidth: 80 }}>
                  <Ionicons name="barbell-outline" size={20} color={theme.primary} />
                  <Text style={{ color: theme.text, fontWeight: '800', fontSize: 18, marginTop: 6 }}>{Math.round(totalVolume)}</Text>
                  <Text style={{ color: theme.muted, fontSize: 10, marginTop: 2 }}>Vol. (kg)</Text>
                </View>
                {totalRestSec > 0 && (
                  <View style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: theme.border, alignItems: 'center', minWidth: 80 }}>
                    <Ionicons name="hourglass-outline" size={20} color={theme.muted} />
                    <Text style={{ color: theme.text, fontWeight: '800', fontSize: 18, marginTop: 6 }}>{formatTime(totalRestSec)}</Text>
                    <Text style={{ color: theme.muted, fontSize: 10, marginTop: 2 }}>{t('workout.rest')}</Text>
                  </View>
                )}
              </View>

              <View style={{ marginTop: 24, width: SCREEN_W - 60 }}>
                {workoutExercises.map((pe, idx) => {
                  const sets = trackedSets.get(idx) ?? [];
                  const done = sets.filter((s) => s.completed).length;
                  return (
                    <View key={pe.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                      <Ionicons name={done === sets.length ? 'checkmark-circle' : 'ellipse-outline'} size={18} color={done === sets.length ? theme.success : theme.border} />
                      <Text style={{ color: theme.text, fontSize: 14, flex: 1 }}>{tExercise(pe.exercises?.name ?? 'Exercice', pe.exercises?.name_fr)}</Text>
                      <Text style={{ color: theme.muted, fontSize: 12 }}>{done}/{sets.length} sets</Text>
                    </View>
                  );
                })}
              </View>

              {/* Post-workout suggestions */}
              <View style={{ marginTop: 28, width: SCREEN_W - 60 }}>
                <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15, marginBottom: 12 }}>
                  Et maintenant ?
                </Text>
                <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
                  <TouchableOpacity
                    onPress={() => { handleFinish().then((ok) => { if (ok) router.push('/(app)/(plugins)/stretching/dashboard' as any); }); }}
                    style={{ flex: 1, minWidth: '45%', backgroundColor: theme.surface, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: theme.border, alignItems: 'center', gap: 6 }}
                  >
                    <Ionicons name="body-outline" size={26} color={theme.primary} />
                    <Text style={{ color: theme.text, fontWeight: '600', fontSize: 13 }}>Stretching</Text>
                    <Text style={{ color: theme.muted, fontSize: 11 }}>Retour au calme</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => { handleFinish().then((ok) => { if (ok) router.push('/(app)/(plugins)/journal/entry' as any); }); }}
                    style={{ flex: 1, minWidth: '45%', backgroundColor: theme.surface, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: theme.border, alignItems: 'center', gap: 6 }}
                  >
                    <Ionicons name="create-outline" size={26} color={theme.primary} />
                    <Text style={{ color: theme.text, fontWeight: '600', fontSize: 13 }}>Journal</Text>
                    <Text style={{ color: theme.muted, fontSize: 11 }}>Humeur post-séance</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => { handleFinish().then((ok) => { if (ok) router.push('/(app)/(plugins)/hydration/dashboard' as any); }); }}
                    style={{ flex: 1, minWidth: '45%', backgroundColor: theme.surface, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: theme.border, alignItems: 'center', gap: 6 }}
                  >
                    <Ionicons name="water-outline" size={26} color={theme.primary} />
                    <Text style={{ color: theme.text, fontWeight: '600', fontSize: 13 }}>Hydratation</Text>
                    <Text style={{ color: theme.muted, fontSize: 11 }}>Boire de l'eau</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => { handleFinish().then((ok) => { if (ok) router.push('/(app)/(plugins)/nutrition/log' as any); }); }}
                    style={{ flex: 1, minWidth: '45%', backgroundColor: theme.surface, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: theme.border, alignItems: 'center', gap: 6 }}
                  >
                    <Ionicons name="nutrition-outline" size={26} color={theme.primary} />
                    <Text style={{ color: theme.text, fontWeight: '600', fontSize: 13 }}>Nutrition</Text>
                    <Text style={{ color: theme.muted, fontSize: 11 }}>Repas post-workout</Text>
                  </TouchableOpacity>
                </View>
              </View>
            </MotiView>
          </ScrollView>

          <View style={{ position: 'absolute', bottom: 0, left: 0, right: 0, padding: 20, paddingBottom: 36, backgroundColor: theme.background }}>
            <TouchableOpacity onPress={handleFinish}
              style={{ backgroundColor: theme.primary, borderRadius: 16, paddingVertical: 18, alignItems: 'center' }}>
              <Text style={{ color: '#fff', fontWeight: '700', fontSize: 17 }}>{t('workout.finishSave')}</Text>
            </TouchableOpacity>
          </View>
        </SafeAreaView>
      );
    }
  }

  // ═══════════════════════════════════════════════════════
  // FREE WORKOUT (no program)
  // ═══════════════════════════════════════════════════════
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', padding: 20, paddingBottom: 12 }}>
        <TouchableOpacity onPress={() => router.back()} style={{ marginRight: 12 }}>
          <Ionicons name="chevron-back" size={24} color={theme.muted} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={{ color: theme.text, fontWeight: '700', fontSize: 18 }}>{t('workout.quickStart')}</Text>
          <Text style={{ color: theme.primary, fontSize: 14, fontWeight: '600' }}>{formatTime(elapsed)}</Text>
        </View>
        <TouchableOpacity onPress={handleEndSession}
          style={{ backgroundColor: theme.danger + '22', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 }}>
          <Text style={{ color: theme.danger, fontWeight: '600', fontSize: 14 }}>Terminer</Text>
        </TouchableOpacity>
        {hasHydration && favContainer && (
          <TouchableOpacity onPress={handleQuickWater}
            style={{ backgroundColor: theme.info + '22', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginLeft: 8, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Ionicons name="water-outline" size={16} color={theme.primary} />
            <Text style={{ color: theme.info, fontWeight: '600', fontSize: 13 }}>
              {waterAdded > 0 ? `${waterAdded}ml` : `${favContainer.ml}ml`}
            </Text>
          </TouchableOpacity>
        )}
      </View>

      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 0, paddingBottom: 120 }}>
        {hasStretching && (
          <DefaultStretchingCard supabase={supabase} skipped={stretchSkipped} onSkip={() => setStretchSkipped(true)} sessionKey={stretchSessionKey} />
        )}
        {freeExercises.length === 0 && (
          <View style={{ alignItems: 'center', marginTop: 48 }}>
            <Ionicons name="barbell-outline" size={44} color={theme.muted} />
            <Text style={{ color: theme.text, fontSize: 16, fontWeight: '600', marginTop: 12 }}>{t('workout.addFirstExercise')}</Text>
            <Text style={{ color: theme.muted, marginTop: 8, textAlign: 'center' }}>{t('workout.addFirstExerciseDesc')}</Text>
          </View>
        )}

        {freeExercises.map((ex, exIdx) => (
          <View key={`${ex.id}-${exIdx}`} style={{ backgroundColor: theme.surface, borderRadius: 16, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: theme.border }}>
            <Text style={{ color: theme.text, fontWeight: '700', fontSize: 15, marginBottom: lastSets.get(ex.id)?.length ? 2 : 12 }}>{tExercise(ex.name, ex.name_fr)}</Text>
            {!!lastSets.get(ex.id)?.length && (
              <Text style={{ color: theme.muted, fontSize: 11, marginBottom: 12 }}>
                Dernière séance : {lastSets.get(ex.id)!.map((p) => `${p.weight_kg ?? '–'}kg×${p.reps ?? '–'}`).join(' · ')}
              </Text>
            )}
            <View style={{ flexDirection: 'row', marginBottom: 8 }}>
              <Text style={{ color: theme.muted, fontSize: 12, width: 30 }}>Série</Text>
              <Text style={{ color: theme.muted, fontSize: 12, flex: 1, textAlign: 'center' }}>Reps</Text>
              <Text style={{ color: theme.muted, fontSize: 12, flex: 1, textAlign: 'center' }}>Poids (kg)</Text>
              <View style={{ width: 40 }} />
            </View>
            {ex.sets.map((s, setIdx) => (
              <View key={setIdx} style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8, gap: 8 }}>
                <Text style={{ color: theme.muted, fontSize: 14, width: 22 }}>{setIdx + 1}</Text>
                <TextInput value={s.reps} onChangeText={(v) => updateFreeSet(exIdx, setIdx, 'reps', v)}
                  placeholder={String(lastSets.get(ex.id)?.[setIdx]?.reps ?? 12)} placeholderTextColor={theme.muted} keyboardType="number-pad"
                  style={{
                    flex: 1, backgroundColor: s.completed ? theme.success + '18' : theme.background, borderRadius: 8, padding: 10,
                    color: theme.text, textAlign: 'center', borderWidth: 1, borderColor: s.completed ? theme.success : theme.border,
                  }} />
                <TextInput value={s.weight} onChangeText={(v) => updateFreeSet(exIdx, setIdx, 'weight', v)}
                  placeholder={String(lastSets.get(ex.id)?.[setIdx]?.weight_kg ?? 60)} placeholderTextColor={theme.muted} keyboardType="decimal-pad"
                  style={{
                    flex: 1, backgroundColor: s.completed ? theme.success + '18' : theme.background, borderRadius: 8, padding: 10,
                    color: theme.text, textAlign: 'center', borderWidth: 1, borderColor: s.completed ? theme.success : theme.border,
                  }} />
                <TouchableOpacity onPress={() => completeFreeSet(exIdx, setIdx)} disabled={s.completed}
                  style={{ backgroundColor: s.completed ? theme.success : theme.success + '22', borderRadius: 8, padding: 8 }}>
                  <Ionicons name="checkmark" size={16} color={s.completed ? '#fff' : theme.success} />
                </TouchableOpacity>
              </View>
            ))}
            <TouchableOpacity onPress={() => addFreeSet(exIdx)} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 }}>
              <Ionicons name="add-circle-outline" size={16} color={theme.primary} />
              <Text style={{ color: theme.primary, fontSize: 13 }}>{t('workout.addSet')}</Text>
            </TouchableOpacity>
          </View>
        ))}

        <TouchableOpacity onPress={() => { setSearchQuery(''); setShowPicker(true); }}
          style={{ borderWidth: 1.5, borderColor: theme.primary, borderStyle: 'dashed', borderRadius: 16, padding: 16, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8 }}>
          <Ionicons name="add" size={20} color={theme.primary} />
          <Text style={{ color: theme.primary, fontWeight: '600', fontSize: 15 }}>{t('workout.addExercise')}</Text>
        </TouchableOpacity>
      </ScrollView>

      {showPicker && (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: theme.background }}>
          <SafeAreaView style={{ flex: 1 }}>
            <View style={{ padding: 20 }}>
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
                <Text style={{ color: theme.text, fontSize: 20, fontWeight: '700' }}>{t('workout.chooseExercise')}</Text>
                <TouchableOpacity onPress={() => setShowPicker(false)}>
                  <Ionicons name="close" size={24} color={theme.muted} />
                </TouchableOpacity>
              </View>
              <TextInput value={searchQuery} onChangeText={setSearchQuery}
                placeholder={t('workout.searchExercise')} placeholderTextColor={theme.muted}
                style={{ backgroundColor: theme.surface, borderRadius: 12, borderWidth: 1, borderColor: theme.border, paddingHorizontal: 16, paddingVertical: 12, color: theme.text, marginBottom: 12 }} />
            </View>
            <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 40 }}>
              {filteredExercises.map((ex) => (
                <TouchableOpacity key={ex.id} onPress={() => addFreeExercise(ex)}
                  style={{ backgroundColor: theme.surface, borderRadius: 12, padding: 14, marginBottom: 8, borderWidth: 1, borderColor: theme.border, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <View style={{ width: 36, height: 36, borderRadius: 8, backgroundColor: theme.primary + '22', alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="barbell-outline" size={16} color={theme.primary} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: theme.text, fontWeight: '500', fontSize: 14 }}>{tExercise(ex.name, ex.name_fr)}</Text>
                    <Text style={{ color: theme.muted, fontSize: 11, marginTop: 2 }}>{ex.muscle_groups.join(', ')}</Text>
                  </View>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </SafeAreaView>
        </View>
      )}
    </SafeAreaView>
  );
}

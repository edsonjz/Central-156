import React, { useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  Calendar,
  Briefcase,
  TrendingUp,
  MessageSquare,
  FileText,
  Upload,
  Plus,
  X,
  Trash2,
  Heart,
  Clock,
  Eye,
  Info,
  Edit,
  Download,
  AlertTriangle,
  UserX,
  Camera,
  Lock,
  Key,
  ShieldAlert,
  Loader2,
  User,
  Send,
  Check,
  Target
} from 'lucide-react';
import { Operator, Role, KPI, Feedback, TeamGoals, OperatorClassification } from '../types';
import { MonthlyKpiRecord } from '../types/monthlyKpi';
import { calculateAverageKPIs, getStatusColor, formatDecimal, generateSystemEmail, getLatestKPIsPerMonth, compressImage, hydratedDocumentsByReg } from '../utils';
import { useAuth } from '../AuthContext';
import { MONTHS } from '../constants';
import {
  saveSingleMonthlyKpi,
  deleteMonthlyKpiRecord,
  fetchMonthKpis,
  fetchOperatorMonthlyHistory,
  resolveCanonicalOperator,
  MONTHLY_KPIS_UPDATED_EVENT
} from '../services/monthlyKpiService';
import {
  uploadOptimizedAvatar,
  uploadOptimizedDocument,
  resolveDocumentDownloadUrl,
  removeStorageDocumentIfApplicable
} from '../services/storageService';

interface OperatorDetailProps {
  operators: Operator[];
  onUpdate: (ops: Operator[] | ((prev: Operator[]) => Operator[])) => void;
  onHydrateOperators?: React.Dispatch<React.SetStateAction<Operator[]>>;
  onSaveOperator: (op: Operator) => void;
  userRole: Role;
  goals: TeamGoals;
  isDataLoading?: boolean;
}

const OperatorDetail: React.FC<OperatorDetailProps> = ({ operators, onUpdate, onHydrateOperators, onSaveOperator, userRole, goals, isDataLoading }) => {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { supabase, userProfile, user, createOperatorAccount } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  const initialTabParam = searchParams.get('tab');
  const resolvedInitialTab: 'kpis' | 'feedback' | 'documents' =
    initialTabParam === 'feedback' || initialTabParam === 'documents' ? initialTabParam : 'kpis';

  const [activeTab, setActiveTab] = useState<'kpis' | 'feedback' | 'documents'>(resolvedInitialTab);
  const [newFeedback, setNewFeedback] = useState('');
  const [modalKPI, setModalKPI] = useState(false);
  const [editingKPI, setEditingKPI] = useState<KPI | null>(null);

  // States para Edição de Feedback
  const [editingFeedback, setEditingFeedback] = useState<string | null>(null); // ID do feedback
  const [editFeedbackText, setEditFeedbackText] = useState('');

  // States para Modal de Acesso
  const [accessModalOpen, setAccessModalOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [isCreatingAccess, setIsCreatingAccess] = useState(false);

  // Estado do formulário KPI
  const [kpiForm, setKpiForm] = useState({
    month: '',
    tma: '',
    nps: '',
    monitoria: ''
  });

  // Estado para rascunho de respostas de feedback (Key: FeedbackID, Value: Text)
  const [replyDrafts, setReplyDrafts] = useState<{ [key: string]: string }>({});
  const [documentsLoadedForReg, setDocumentsLoadedForReg] = useState<string | null>(null);
  const docsConfirmedRegsRef = useRef<Set<string>>(new Set());
  const [monthlyHistory, setMonthlyHistory] = useState<MonthlyKpiRecord[]>([]);
  const [kpiRefreshTick, setKpiRefreshTick] = useState(0);

  React.useEffect(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam === 'kpis' || tabParam === 'feedback' || tabParam === 'documents') {
      setActiveTab(tabParam);
    }
  }, [searchParams]);

  React.useEffect(() => {
    const handleUpdated = () => setKpiRefreshTick(t => t + 1);
    window.addEventListener(MONTHLY_KPIS_UPDATED_EVENT, handleUpdated);
    return () => window.removeEventListener(MONTHLY_KPIS_UPDATED_EVENT, handleUpdated);
  }, []);

  // Lógica de Seleção do Operador (Operadores só podem visualizar a própria ficha)
  const isSupervisor = userRole === Role.SUPERVISOR;
  let operator: Operator | undefined = undefined;
  const cleanId = isSupervisor && id ? String(id).trim() : '';

  if (cleanId) {
    operator = operators.find(o => String(o.registration).trim() === cleanId);
  } else {
    if (userProfile?.registration) {
      const cleanProfileReg = String(userProfile.registration).trim();
      operator = operators.find(o => String(o.registration).trim() === cleanProfileReg);
    }
    if (!operator && user?.id) {
      operator = operators.find(o => o.user_id === user.id);
    }
    if (!operator && userRole === Role.OPERATOR && operators.length === 1) {
      operator = operators[0];
    }
    if (!operator && userProfile && userProfile.registration !== 'SUPERVISOR') {
      operator = userProfile;
    }
  }

  const targetRegistration = operator?.registration ? String(operator.registration).trim() : cleanId;

  // Carrega histórico mensal real da tabela monthly_kpis para sincronizar Excel/edições manuais na ficha
  React.useEffect(() => {
    if (!supabase || !operator?.name) {
      setMonthlyHistory([]);
      return;
    }
    let cancelled = false;
    const canonical = resolveCanonicalOperator(operator.name, operator.registration);
    fetchOperatorMonthlyHistory(supabase, canonical.operador_chave, operator.registration, {
      forceRefresh: kpiRefreshTick > 0
    }).then(({ data }) => {
      if (!cancelled) {
        setMonthlyHistory(data || []);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [supabase, operator?.name, operator?.registration, kpiRefreshTick]);

  // Carrega a coluna pesada 'documents' (Base64) APENAS sob demanda quando a aba Documentos é aberta,
  // hidratando apenas o estado local (sem disparar UPSERT de volta ao Supabase!)
  React.useEffect(() => {
    if (!supabase || !targetRegistration || activeTab !== 'documents') return;
    if (hydratedDocumentsByReg.has(targetRegistration) || documentsLoadedForReg === targetRegistration) return;

    hydratedDocumentsByReg.add(targetRegistration);
    setDocumentsLoadedForReg(targetRegistration);

    supabase
      .from('operators')
      .select('registration, documents, user_id')
      .eq('registration', targetRegistration)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) {
          hydratedDocumentsByReg.delete(targetRegistration);
          return;
        }
        docsConfirmedRegsRef.current.add(targetRegistration);
        if (data && onHydrateOperators) {
          onHydrateOperators(prev => {
            const exists = prev.some(o => String(o.registration).trim() === targetRegistration);
            if (!exists) return prev;
            return prev.map(o => {
              if (String(o.registration).trim() !== targetRegistration) return o;
              return {
                ...o,
                user_id: data.user_id || o.user_id,
                documents: Array.isArray(data.documents) ? data.documents : (o.documents || [])
              };
            });
          });
        }
      });
  }, [supabase, targetRegistration, activeTab, documentsLoadedForReg, onHydrateOperators]);

  // Efeito para marcar feedbacks como lidos quando o supervisor visualiza a aba
  React.useEffect(() => {
    if (operator && activeTab === 'feedback' && userRole === Role.SUPERVISOR && operator.feedbacks?.some(f => f.operatorResponse && f.isRead === false)) {
      const updatedFeedbacks = operator.feedbacks.map(f =>
        (f.operatorResponse && f.isRead === false) ? { ...f, isRead: true } : f
      );

      // OTIMIZADO: Salva apenas este operador
      onSaveOperator({ ...operator, feedbacks: updatedFeedbacks });
    }
  }, [activeTab, userRole, operator?.feedbacks, targetRegistration]);

  const mergedKpis = React.useMemo(() => {
    const base = Array.isArray(operator?.kpis) ? [...operator.kpis] : [];
    if (!monthlyHistory || monthlyHistory.length === 0) return base;

    const byMonthExisting = new Map<string, KPI[]>();
    for (const k of base) {
      const arr = byMonthExisting.get(k.month) || [];
      arr.push(k);
      byMonthExisting.set(k.month, arr);
    }

    const result = [...base];
    for (const rec of monthlyHistory) {
      const monthKey = `${rec.ano}-${String(rec.mes).padStart(2, '0')}`;
      const existingForMonth = byMonthExisting.get(monthKey) || [];
      if (existingForMonth.length === 0) {
        result.push({
          id: `mk_${rec.ano}_${rec.mes}`,
          month: monthKey,
          tma: rec.tma || '00:00:00',
          nps: rec.nps ?? 0,
          monitoria: rec.monitoria ?? 0,
          abs: rec.abs ?? undefined,
          createdAt: rec.updated_at || rec.created_at || `${monthKey}-01T00:00:00.000Z`
        });
      } else {
        const latestIdx = existingForMonth.reduce((bestIdx, cur, idx, list) => {
          const tBest = list[bestIdx].createdAt ? new Date(list[bestIdx].createdAt!).getTime() : 0;
          const tCur = cur.createdAt ? new Date(cur.createdAt).getTime() : 0;
          return tCur >= tBest ? idx : bestIdx;
        }, 0);
        const targetId = existingForMonth[latestIdx].id;
        const resIdx = result.findIndex(k => k.id === targetId);
        if (resIdx >= 0) {
          result[resIdx] = {
            ...result[resIdx],
            tma: rec.tma || result[resIdx].tma || '00:00:00',
            nps: rec.nps ?? result[resIdx].nps ?? 0,
            monitoria: rec.monitoria ?? result[resIdx].monitoria ?? 0,
            abs: rec.abs ?? result[resIdx].abs
          };
        }
      }
    }
    return result;
  }, [operator?.kpis, monthlyHistory]);

  if (isDataLoading && !operator) {
    return (
      <div className="p-20 flex flex-col items-center justify-center space-y-4">
        <Loader2 className="w-10 h-10 text-blue-600 animate-spin" />
        <p className="text-sm font-semibold text-slate-500">Carregando informações do colaborador...</p>
      </div>
    );
  }

  if (!operator) {
    return (
      <div className="p-20 text-center space-y-4 animate-in fade-in">
        <div className="w-20 h-20 bg-gray-100 rounded-full flex items-center justify-center mx-auto text-gray-400">
          <UserX size={40} />
        </div>
        <h2 className="text-xl font-bold text-gray-900">Operador não encontrado</h2>
        <p className="text-gray-500 max-w-md mx-auto">
          {id
            ? "O colaborador pode ter sido removido ou o link está incorreto."
            : "Não foi possível carregar seus dados no momento. Se você acabou de ser cadastrado, solicite ao supervisor que verifique se o seu perfil foi vinculado corretamente."}
        </p>
        <button onClick={() => navigate('/')} className="text-blue-600 font-bold hover:underline">Voltar ao início</button>
      </div>
    );
  }

  const stats = calculateAverageKPIs(getLatestKPIsPerMonth(mergedKpis));

  const handlePhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !operator) return;

    try {
      // OTIMIZAÇÃO MÁXIMA: Comprime avatar para 160x160 WebP (~6-10 KB) e armazena no Supabase Storage
      // com Cache-Control de 1 ano (com fallback transparente para Base64 comprimido se bucket ausente)
      const optimizedPhotoUrl = await uploadOptimizedAvatar(supabase, operator.registration, file);
      onSaveOperator({ ...operator, photoUrl: optimizedPhotoUrl });
    } catch (err) {
      console.warn('Falha na otimização da foto, usando fallback comprimido:', err);
      const compressedPhoto = await compressImage(file, 160, 160, 0.78);
      onSaveOperator({ ...operator, photoUrl: compressedPhoto });
    } finally {
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const handleDeleteOperator = async () => {
    const confirmPrimary = window.confirm(`Deseja realmente EXCLUIR PERMANENTEMENTE o operador ${operator!.name}?`);
    if (confirmPrimary) {
      const confirmSecondary = window.confirm(`Atenção: Esta ação NÃO PODE SER DESFEITA e apagará todo o histórico de KPIs e documentos. Confirmar exclusão?`);
      if (confirmSecondary) {
        // 1. Atualiza UI Local
        onUpdate(prev => {
          const newList = (Array.isArray(prev) ? prev : []).filter(o => o.registration !== targetRegistration);
          return newList;
        });

        // 2. Remove do Banco de Dados (Supabase)
        if (supabase) {
          try {
            const { error } = await supabase.from('operators').delete().eq('registration', targetRegistration);
            if (error) {
              console.error("Erro ao excluir do banco:", error);
              alert("Erro ao excluir do banco de dados. Verifique o console.");
              // Opcional: Recarregar página se falhar
              return;
            }
          } catch (err) {
            console.error(err);
          }
        }

        navigate('/operators');
      }
    }
  };

  const handleCreateAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPassword || newPassword.length < 6) {
      alert("A senha deve ter no mínimo 6 caracteres.");
      return;
    }

    setIsCreatingAccess(true);

    try {
      if (!supabase || !operator) throw new Error("Conexão com banco não estabelecida.");

      const email = generateSystemEmail(operator.registration);

      const { data, error } = await createOperatorAccount(
        email,
        newPassword,
        {
          registration: operator.registration,
          role: 'Operador',
          name: operator.name
        }
      );

      if (error) {
        if (error.message.includes("already registered")) {
          alert("Este login já existe no sistema de autenticação. Tente excluir o operador e criar novamente se precisar resetar o acesso.");
        } else {
          throw error;
        }
        setIsCreatingAccess(false);
        return;
      }

      if (data.user) {
        const { error: updateError } = await supabase
          .from('operators')
          .update({ user_id: data.user.id })
          .eq('registration', operator.registration);

        if (updateError) throw updateError;

        // OTIMIZADO
        onSaveOperator({ ...operator, user_id: data.user!.id });

        setAccessModalOpen(false);
        alert(`ACESSO CRIADO COM SUCESSO!\n\nEntregue ao operador:\nLogin: ${operator.registration}\nSenha: ${newPassword}`);
      }

    } catch (err: any) {
      console.error(err);
      alert(`Erro ao criar acesso: ${err.message}`);
    } finally {
      setIsCreatingAccess(false);
    }
  };

  // --- KPI LOGIC ---

  const getCurrentYearMonth = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  };

  const handleOpenKPIModal = (kpi?: KPI) => {
    if (kpi) {
      setEditingKPI(kpi);
      setKpiForm({
        month: kpi.month || getCurrentYearMonth(),
        tma: kpi.tma || '',
        nps: kpi.nps !== null ? String(kpi.nps) : '',
        monitoria: kpi.monitoria !== null ? String(kpi.monitoria) : ''
      });
    } else {
      setEditingKPI(null);
      // Ao abrir novo lançamento, já preenche automaticamente o Mês e Ano atual para agilizar o lançamento
      setKpiForm({ month: getCurrentYearMonth(), tma: '', nps: '', monitoria: '' });
    }
    setModalKPI(true);
  };

  const handleSaveKPI = async (e: React.FormEvent) => {
    e.preventDefault();

    const targetMonth = kpiForm.month || getCurrentYearMonth();

    // Converte strings vazias para null
    const finalKPI = {
      tma: kpiForm.tma.trim() === '' ? null : kpiForm.tma.trim(),
      nps: kpiForm.nps === '' ? null : Number(kpiForm.nps),
      monitoria: kpiForm.monitoria === '' ? null : Number(kpiForm.monitoria),
      month: targetMonth
    };

    if (!operator) return;

    let updatedKpis;
    if (editingKPI) {
      const existsInBase = operator.kpis.some(k => k.id === editingKPI.id);
      updatedKpis = existsInBase
        ? operator.kpis.map(k =>
            k.id === editingKPI.id
              ? { ...k, ...finalKPI }
              : k
          )
        : [
            ...operator.kpis,
            {
              id: Math.random().toString(),
              ...finalKPI,
              createdAt: editingKPI.createdAt || new Date().toISOString()
            }
          ];
    } else {
      const newKpi: KPI = {
        id: Math.random().toString(),
        ...finalKPI,
        createdAt: new Date().toISOString()
      };
      updatedKpis = [...operator.kpis, newKpi];
    }

    // 1. Salva na ficha do operador (public.operators)
    onSaveOperator({ ...operator, kpis: updatedKpis });

    // 2. Sincroniza automaticamente com o Snapshot Mensal de Indicadores (preservando ABS/observações existentes)
    const [anoStr, mesStr] = targetMonth.split('-');
    const anoNum = Number(anoStr);
    const mesNum = Number(mesStr);
    if (anoNum && mesNum) {
      const canonical = resolveCanonicalOperator(operator.name, operator.registration);
      const { data: monthList } = await fetchMonthKpis(supabase, anoNum, mesNum, {
        isAdmin: userRole === Role.SUPERVISOR
      });
      const existingSnap = (monthList || []).find(
        r =>
          r.operador_chave === canonical.operador_chave ||
          (r.matricula && String(r.matricula).trim() === String(operator.registration).trim())
      );

      await saveSingleMonthlyKpi(supabase, {
        ...(existingSnap || {}),
        ano: anoNum,
        mes: mesNum,
        operador_chave: existingSnap?.operador_chave || canonical.operador_chave,
        operador_nome: existingSnap?.operador_nome || operator.name,
        matricula: existingSnap?.matricula ?? operator.registration,
        tma: finalKPI.tma,
        tma_segundos: null,
        nps: finalKPI.nps,
        monitoria: finalKPI.monitoria,
        abs: existingSnap?.abs ?? null,
        equipe_turno:
          existingSnap?.equipe_turno ||
          `${operator.classification || 'Central 156'} / ${operator.workMode || 'Presencial'}`,
        status_mes: existingSnap?.status_mes || (operator.active !== false ? 'Ativo' : 'Desligado'),
        observacoes: existingSnap?.observacoes ?? null
      });
    }

    setModalKPI(false);
  };

  const handleDeleteKPI = async (kpiId: string) => {
    if (window.confirm('Tem certeza que deseja excluir permanentemente este indicador de KPI?') && operator) {
      const kpiToDelete = mergedKpis.find(k => k.id === kpiId);
      const remainingKpis = operator.kpis.filter(k => k.id !== kpiId);
      onSaveOperator({ ...operator, kpis: remainingKpis });

      if (kpiToDelete?.month) {
        const [anoStr, mesStr] = kpiToDelete.month.split('-');
        const anoNum = Number(anoStr);
        const mesNum = Number(mesStr);
        if (anoNum && mesNum) {
          const canonical = resolveCanonicalOperator(operator.name, operator.registration);
          const sameMonthRemaining = remainingKpis.filter(k => k.month === kpiToDelete.month);
          if (sameMonthRemaining.length > 0) {
            const latest = sameMonthRemaining.reduce((lat, cur) => {
              if (!lat.createdAt) return cur;
              if (!cur.createdAt) return lat;
              return new Date(cur.createdAt) > new Date(lat.createdAt) ? cur : lat;
            }, sameMonthRemaining[0]);
            await saveSingleMonthlyKpi(supabase, {
              ano: anoNum,
              mes: mesNum,
              operador_chave: canonical.operador_chave,
              operador_nome: operator.name,
              matricula: operator.registration,
              tma: latest.tma ?? null,
              tma_segundos: null,
              nps: latest.nps ?? null,
              monitoria: latest.monitoria ?? null,
              abs: latest.abs ?? null,
              equipe_turno: `${operator.classification || 'Central 156'} / ${operator.workMode || 'Presencial'}`,
              status_mes: operator.active !== false ? 'Ativo' : 'Desligado',
              observacoes: null
            });
          } else {
            await deleteMonthlyKpiRecord(supabase, anoNum, mesNum, canonical.operador_chave);
          }
        }
      }
    }
  };

  // --- FEEDBACK LOGIC ---

  const handleAddFeedback = () => {
    if (!newFeedback.trim()) return;
    const feedback: Feedback = {
      id: Math.random().toString(),
      date: new Date().toLocaleDateString('pt-BR'),
      supervisorId: 'sup-1',
      supervisorName: 'Supervisor',
      comment: newFeedback
    };

    if (operator) {
      onSaveOperator({ ...operator, feedbacks: [feedback, ...operator.feedbacks] });
    }
    setNewFeedback('');
  };

  const handleDeleteFeedback = (feedbackId: string) => {
    if (window.confirm('Deseja excluir este feedback permanentemente?') && operator) {
      onSaveOperator({ ...operator, feedbacks: operator.feedbacks.filter(f => f.id !== feedbackId) });
    }
  };

  const handleStartEditFeedback = (feedback: Feedback) => {
    setEditingFeedback(feedback.id);
    setEditFeedbackText(feedback.comment);
  };

  const handleSaveEditedFeedback = (feedbackId: string) => {
    if (!editFeedbackText.trim() || !operator) return;

    onSaveOperator({
      ...operator,
      feedbacks: operator.feedbacks.map(f => f.id === feedbackId ? { ...f, comment: editFeedbackText } : f)
    });

    setEditingFeedback(null);
    setEditFeedbackText('');
  };

  const handleSendResponse = (feedbackId: string) => {
    const responseText = replyDrafts[feedbackId];
    if (!responseText?.trim() || !operator) return;

    onSaveOperator({
      ...operator,
      feedbacks: operator.feedbacks.map(f => f.id === feedbackId ? { ...f, operatorResponse: responseText, isRead: false } : f)
    });

    // Limpa o rascunho
    const newDrafts = { ...replyDrafts };
    delete newDrafts[feedbackId];
    setReplyDrafts(newDrafts);
  };

  // --- DOCUMENTS LOGIC ---

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !operator) return;

    // VALIDAÇÃO DE SEGURANÇA E OTIMIZAÇÃO DE DADOS (Limite seguro de 2.5 MB por documento)
    const MAX_FILE_SIZE_BYTES = 2.5 * 1024 * 1024; // 2.5 MB
    if (file.size > MAX_FILE_SIZE_BYTES) {
      const sizeInMb = (file.size / (1024 * 1024)).toFixed(1);
      alert(`O arquivo selecionado possui ${sizeInMb} MB.\n\nPara otimizar o banco de dados e evitar lentidão, o limite máximo por documento é de 2.5 MB. Por favor, anexe um arquivo menor ou reduza a resolução do PDF.`);
      if (fileInputRef.current) fileInputRef.current.value = '';
      return;
    }

    try {
      const { url: storedUrl, type: storedType } = await uploadOptimizedDocument(
        supabase,
        operator.registration,
        file
      );

      const newDoc = {
        id: Math.random().toString(),
        name: file.name,
        type: storedType,
        url: storedUrl,
        date: new Date().toLocaleDateString('pt-BR')
      };

      let baseDocs = operator.documents || [];
      if (supabase && targetRegistration && baseDocs.length === 0 && !docsConfirmedRegsRef.current.has(targetRegistration)) {
        const { data: fresh } = await supabase
          .from('operators')
          .select('documents')
          .eq('registration', targetRegistration)
          .maybeSingle();
        if (Array.isArray(fresh?.documents)) {
          baseDocs = fresh.documents;
        }
        docsConfirmedRegsRef.current.add(targetRegistration);
      }
      onSaveOperator({ ...operator, documents: [...baseDocs, newDoc] });
    } catch (err: any) {
      console.error('Erro ao enviar documento:', err);
      alert(`Erro ao anexar documento: ${err?.message || 'Falha inesperada'}`);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDownloadDocument = async (doc: { name: string; url: string }) => {
    try {
      const resolvedUrl = await resolveDocumentDownloadUrl(supabase, doc.url);
      const link = document.createElement('a');
      link.href = resolvedUrl;
      link.download = doc.name;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error('Erro ao abrir documento:', err);
    }
  };

  const handleDeleteDocument = async (docId: string) => {
    if (window.confirm('Deseja excluir este anexo permanentemente?') && operator) {
      const targetDoc = (operator.documents || []).find(d => d.id === docId);
      onSaveOperator({ ...operator, documents: (operator.documents || []).filter(d => d.id !== docId) });
      if (targetDoc?.url) {
        await removeStorageDocumentIfApplicable(supabase, targetDoc.url);
      }
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto pb-12">
      {/* Top Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-2 border-b border-slate-200/60">
        <div className="flex items-center gap-3">
          <button
            onClick={() => (isSupervisor ? navigate(-1) : navigate('/'))}
            className="p-2.5 bg-white border border-slate-200/80 rounded-xl hover:bg-slate-50 text-slate-600 transition-colors shadow-sm"
            title="Voltar"
          >
            <ArrowLeft size={18} />
          </button>
          <div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 tracking-tight flex items-center gap-2">
              {isSupervisor ? 'Ficha do Colaborador' : 'Meu Perfil & Indicadores'}
              <span className="text-xs font-mono font-bold text-blue-600 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-200/60">
                #{operator.registration}
              </span>
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">{operator.name} • {operator.role}</p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => navigate(userRole === Role.SUPERVISOR ? '/pdi' : '/my-pdi')}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-xl text-xs font-bold transition-all border border-blue-200 shadow-sm"
          >
            <Target size={16} />
            <span>PDI 360°</span>
          </button>

          {userRole === Role.SUPERVISOR && (
            <button
              onClick={handleDeleteOperator}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-rose-600 hover:bg-rose-50 rounded-xl text-xs font-bold transition-all border border-rose-200/60 shadow-sm"
            >
              <Trash2 size={16} />
              <span>Excluir Colaborador</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Lado Esquerdo: Info */}
        <div className="space-y-6">
          <div className="bg-white p-6 sm:p-7 rounded-2xl shadow-sm border border-slate-200/80 flex flex-col items-center text-center">
            <div
              className="relative group cursor-pointer mb-5"
              onClick={() => userRole === Role.SUPERVISOR && photoInputRef.current?.click()}
            >
              <div className="w-28 h-28 rounded-2xl bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center text-3xl font-extrabold text-white shadow-lg shadow-blue-500/20 overflow-hidden ring-4 ring-white">
                {operator.photoUrl ? (
                  <img src={operator.photoUrl} alt={operator.name} className="w-full h-full object-cover" />
                ) : (
                  operator.name.charAt(0)
                )}
              </div>
              {userRole === Role.SUPERVISOR && (
                <div className="absolute inset-0 bg-slate-950/50 rounded-2xl flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
                  <Camera className="text-white" size={22} />
                  <span className="sr-only">Trocar foto</span>
                </div>
              )}
              <input
                type="file"
                ref={photoInputRef}
                className="hidden"
                accept="image/*"
                onChange={handlePhotoUpload}
              />
            </div>
            <h2 className="text-lg font-bold text-slate-900 leading-tight">{operator.name}</h2>
            <p className="text-blue-600 font-semibold text-xs mt-1 mb-5">{operator.role}</p>

            {/* Indicador de Acesso */}
            {operator.user_id ? (
              <div className="w-full bg-emerald-50 border border-emerald-200/60 rounded-xl p-2.5 mb-5 flex items-center justify-center gap-2">
                <ShieldAlert size={15} className="text-emerald-600" />
                <span className="text-xs font-bold text-emerald-700">Acesso ao Sistema Ativo</span>
              </div>
            ) : (
              <div className="w-full mb-5">
                {userRole === Role.SUPERVISOR && (
                  <button
                    onClick={() => {
                      setNewPassword('123456');
                      setAccessModalOpen(true);
                    }}
                    className="w-full bg-slate-900 hover:bg-slate-800 text-white py-2.5 px-4 rounded-xl text-xs font-bold shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2"
                  >
                    <Key size={15} />
                    <span>Criar Acesso / Senha</span>
                  </button>
                )}
                <p className="text-[10px] text-slate-400 mt-1.5 text-center">Colaborador sem credenciais criadas.</p>
              </div>
            )}

            <div className="w-full grid grid-cols-2 gap-3 pt-5 border-t border-slate-100 text-left">
              <div>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Matrícula</p>
                <p className="text-sm font-mono font-bold text-slate-800 mt-0.5">#{operator.registration}</p>
              </div>
              <div>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Status</p>
                <span className={`inline-flex items-center gap-1 text-xs font-bold mt-0.5 ${operator.active ? 'text-emerald-600' : 'text-slate-400'}`}>
                  <span className={`w-1.5 h-1.5 rounded-full ${operator.active ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                  {operator.active ? 'Ativo' : 'Inativo'}
                </span>
              </div>
            </div>
          </div>

          <div className="bg-white p-6 rounded-2xl shadow-sm border border-slate-200/80">
            <h3 className="font-extrabold text-xs uppercase tracking-wider text-slate-400 mb-4">Dados Funcionais</h3>
            <div className="space-y-3.5">
              <div className="flex items-center gap-3 text-xs font-medium text-slate-700">
                <Briefcase className="text-slate-400 shrink-0" size={16} />
                <span>Modalidade: <strong className="text-slate-900">{operator.workMode}</strong></span>
              </div>
              <div className="flex items-center gap-3 text-xs font-medium text-slate-700">
                <Calendar className="text-slate-400 shrink-0" size={16} />
                <span>Admissão: <strong className="text-slate-900">{operator.admissionDate}</strong></span>
              </div>
              <div className="flex items-center gap-3 text-xs font-medium text-slate-700">
                <AlertTriangle className="text-slate-400 shrink-0" size={16} />
                <span>Vínculo: <strong className="text-slate-900">{operator.linkType}</strong></span>
              </div>
              <div className="flex items-center gap-3 text-xs font-medium text-slate-700">
                <Info className="text-slate-400 shrink-0" size={16} />
                <span>Atribuição: <strong className="text-slate-900">{operator.classification || 'Outros'}</strong></span>
              </div>
            </div>
          </div>
        </div>

        {/* Lado Direito: KPIs e Abas */}
        <div className="lg:col-span-2 space-y-6">
          <div className="grid grid-cols-3 gap-3 sm:gap-4">
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-sm">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">TMA Médio</p>
              <p className={`text-xl sm:text-2xl font-extrabold mt-1 ${getStatusColor(stats.tma, goals.tma, 'lower')}`}>
                {stats.tma === '00:00:00' ? '-' : stats.tma}
              </p>
              <span className="text-[10px] text-slate-400 font-medium">Meta: {goals.tma}</span>
            </div>
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-sm">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">NPS Médio</p>
              <p className={`text-xl sm:text-2xl font-extrabold mt-1 ${getStatusColor(stats.nps, goals.nps)}`}>
                {formatDecimal(stats.nps)}
              </p>
              <span className="text-[10px] text-slate-400 font-medium">Meta: {goals.nps}</span>
            </div>
            <div className="bg-white p-4 sm:p-5 rounded-2xl border border-slate-200/80 shadow-sm">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Qualidade</p>
              <p className={`text-xl sm:text-2xl font-extrabold mt-1 ${getStatusColor(stats.monitoria, goals.monitoria)}`}>
                {formatDecimal(stats.monitoria)}
              </p>
              <span className="text-[10px] text-slate-400 font-medium">Meta: {goals.monitoria}</span>
            </div>
          </div>

          <div className="flex gap-1.5 p-1 bg-slate-200/70 rounded-xl w-fit">
            {(['kpis', 'feedback', 'documents'] as const).map(tab => (
              <button
                key={tab}
                onClick={() => setActiveTab(tab)}
                className={`px-4 sm:px-6 py-2 rounded-lg text-xs sm:text-sm font-bold transition-all cursor-pointer ${activeTab === tab ? 'bg-white shadow-sm text-blue-600' : 'text-slate-600 hover:text-slate-900'}`}
              >
                {tab === 'kpis' ? 'Indicadores' : tab === 'feedback' ? 'Feedbacks' : 'Documentos'}
              </button>
            ))}
          </div>

          <div className="bg-white p-6 sm:p-8 rounded-2xl shadow-sm border border-slate-200/80 min-h-[400px]">
            {activeTab === 'kpis' && (
              <div className="space-y-6">
                <div className="flex justify-between items-center">
                  <h4 className="font-bold text-lg">Histórico de Performance</h4>
                  {userRole === Role.SUPERVISOR && (
                    <button
                      onClick={() => handleOpenKPIModal()}
                      className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-xl text-sm font-bold hover:bg-blue-700 transition-colors shadow-md"
                    >
                      <Plus size={18} /> Novo Lançamento
                    </button>
                  )}
                </div>

                {/* Painel Rápido no Topo: aparece imediatamente ao clicar em Novo Lançamento sem precisar rolar a página */}
                {modalKPI && (
                  <div className="bg-blue-50/70 border-2 border-blue-200 rounded-2xl p-5 shadow-md animate-in fade-in duration-150">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2">
                        <div className="p-2 rounded-xl bg-blue-600 text-white">
                          <TrendingUp size={16} />
                        </div>
                        <div>
                          <h5 className="font-black text-sm text-slate-900">
                            {editingKPI ? 'Editar Indicadores' : 'Lançar Indicadores (Acesso Rápido)'}
                          </h5>
                          <p className="text-[11px] text-slate-500">
                            Mês e Ano atuais já preenchidos automaticamente • Altere qualquer campo se desejar
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setModalKPI(false)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-white/80"
                      >
                        <X size={18} />
                      </button>
                    </div>

                    <form onSubmit={handleSaveKPI} className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
                      <div className="sm:col-span-2">
                        <label className="text-[11px] font-black text-slate-600 block mb-1 uppercase">
                          Mês / Ano de Referência
                        </label>
                        <div className="flex items-center gap-2">
                          <select
                            className="flex-1 bg-white border border-slate-300 rounded-xl p-2.5 text-xs font-bold text-slate-800 outline-none focus:border-blue-500"
                            value={Number((kpiForm.month || getCurrentYearMonth()).split('-')[1])}
                            onChange={e => {
                              const yr = (kpiForm.month || getCurrentYearMonth()).split('-')[0];
                              const mn = String(e.target.value).padStart(2, '0');
                              setKpiForm({ ...kpiForm, month: `${yr}-${mn}` });
                            }}
                          >
                            {MONTHS.map((m, idx) => (
                              <option key={m} value={idx + 1}>
                                {m}
                              </option>
                            ))}
                          </select>
                          <select
                            className="w-24 bg-white border border-slate-300 rounded-xl p-2.5 text-xs font-bold text-slate-800 outline-none focus:border-blue-500"
                            value={Number((kpiForm.month || getCurrentYearMonth()).split('-')[0])}
                            onChange={e => {
                              const yr = e.target.value;
                              const mn = (kpiForm.month || getCurrentYearMonth()).split('-')[1] || '01';
                              setKpiForm({ ...kpiForm, month: `${yr}-${mn}` });
                            }}
                          >
                            {[2024, 2025, 2026, 2027].map(y => (
                              <option key={y} value={y}>
                                {y}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div>
                        <label className="text-[11px] font-black text-slate-600 block mb-1 uppercase">
                          TMA (hh:mm:ss)
                        </label>
                        <input
                          type="text"
                          autoFocus
                          placeholder="00:04:15"
                          className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-xs font-mono font-bold text-slate-800 outline-none focus:border-blue-500"
                          value={kpiForm.tma}
                          onChange={e => setKpiForm({ ...kpiForm, tma: e.target.value })}
                        />
                      </div>

                      <div>
                        <label className="text-[11px] font-black text-slate-600 block mb-1 uppercase">
                          NPS (0-100)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          max="100"
                          min="0"
                          placeholder="92.5"
                          className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-xs font-bold text-slate-800 outline-none focus:border-blue-500"
                          value={kpiForm.nps}
                          onChange={e => setKpiForm({ ...kpiForm, nps: e.target.value })}
                        />
                      </div>

                      <div>
                        <label className="text-[11px] font-black text-slate-600 block mb-1 uppercase">
                          Monitoria (%)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          max="100"
                          min="0"
                          placeholder="96.0"
                          className="w-full bg-white border border-slate-300 rounded-xl p-2.5 text-xs font-bold text-slate-800 outline-none focus:border-blue-500"
                          value={kpiForm.monitoria}
                          onChange={e => setKpiForm({ ...kpiForm, monitoria: e.target.value })}
                        />
                      </div>

                      <div className="sm:col-span-5 flex items-center justify-end gap-2 pt-2 border-t border-blue-200/60">
                        <button
                          type="button"
                          onClick={() => setModalKPI(false)}
                          className="px-4 py-2 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-bold hover:bg-slate-100"
                        >
                          Cancelar
                        </button>
                        <button
                          type="submit"
                          className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black shadow-md transition-all"
                        >
                          <Check size={15} />
                          <span>{editingKPI ? 'Salvar Alterações' : 'Confirmar Lançamento'}</span>
                        </button>
                      </div>
                    </form>
                  </div>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[500px]">
                    <thead>
                      <tr className="text-left border-b text-xs font-bold text-gray-400">
                        <th className="pb-4 uppercase">Mês/Ano</th>
                        <th className="pb-4 uppercase">TMA</th>
                        <th className="pb-4 uppercase">NPS</th>
                        <th className="pb-4 uppercase">Monitoria</th>
                        {userRole === Role.SUPERVISOR && <th className="pb-4 text-right">AÇÕES</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {mergedKpis.length === 0 ? (
                        <tr>
                          <td colSpan={userRole === Role.SUPERVISOR ? 5 : 4} className="py-20 text-center text-gray-400 italic">
                            <TrendingUp className="mx-auto mb-2 opacity-20" size={48} />
                            Nenhum indicador registrado para este período.
                          </td>
                        </tr>
                      ) : (
                        [...mergedKpis]
                          .sort((a, b) => {
                            // Primeiro pelo mês (desc)
                            if (a.month !== b.month) return b.month.localeCompare(a.month);
                            // Depois pela data de criação (desc) - mais recente primeiro
                            const dateA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                            const dateB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
                            return dateB - dateA;
                          })
                          .map((kpi) => {
                            // Verifica se é o mais recente deste mês no array completo
                            const latestOfThisMonth = getLatestKPIsPerMonth(mergedKpis).some(lk => lk.id === kpi.id);

                            return (
                              <tr key={kpi.id} className={`border-b last:border-0 hover:bg-gray-50 transition-colors group ${!latestOfThisMonth ? 'opacity-50' : ''}`}>
                                <td className="py-4">
                                  <div className="flex flex-col">
                                    <span className="font-bold">{kpi.month}</span>
                                    {latestOfThisMonth && (
                                      <span className="text-[9px] font-black text-emerald-600 bg-emerald-50 px-1.5 py-0.5 rounded w-fit uppercase tracking-wider mt-1">
                                        Oficial / Recente
                                      </span>
                                    )}
                                    {!latestOfThisMonth && kpi.createdAt && (
                                      <span className="text-[8px] text-gray-400 mt-0.5">
                                        Lançado em: {new Date(kpi.createdAt).toLocaleString('pt-BR')}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className={`py-4 font-semibold ${getStatusColor(kpi.tma, goals.tma, 'lower')}`}>
                                  {kpi.tma || '-'}
                                </td>
                                <td className={`py-4 font-semibold ${getStatusColor(kpi.nps, goals.nps)}`}>
                                  {formatDecimal(kpi.nps)}
                                </td>
                                <td className={`py-4 font-semibold ${getStatusColor(kpi.monitoria, goals.monitoria)}`}>
                                  {formatDecimal(kpi.monitoria)}
                                </td>
                                {userRole === Role.SUPERVISOR && (
                                  <td className="py-4 text-right">
                                    <div className="flex items-center justify-end gap-2">
                                      <button
                                        onClick={() => handleOpenKPIModal(kpi)}
                                        className="p-2 text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                                        title="Editar lançamento"
                                      >
                                        <Edit size={16} />
                                      </button>
                                      <button
                                        onClick={() => handleDeleteKPI(kpi.id)}
                                        className="p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                        title="Excluir lançamento"
                                      >
                                        <Trash2 size={16} />
                                      </button>
                                      <div className="text-[10px] italic text-gray-400 ml-2">
                                        {kpi.createdAt ? `ID: ${kpi.id.slice(-4)}` : 'Legado'}
                                      </div>
                                    </div>
                                  </td>
                                )}
                              </tr>
                            );
                          })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeTab === 'feedback' && (
              <div className="space-y-6">
                {userRole === Role.SUPERVISOR && (
                  <div className="bg-blue-50/50 p-6 rounded-2xl border border-blue-100 space-y-4">
                    <textarea
                      value={newFeedback}
                      onChange={e => setNewFeedback(e.target.value)}
                      placeholder="Descreva o feedback para o colaborador..."
                      className="w-full p-4 border rounded-xl h-24 text-sm focus:ring-2 focus:ring-blue-500/20 outline-none resize-none"
                    />
                    <button
                      onClick={handleAddFeedback}
                      className="bg-blue-600 text-white px-6 py-2 rounded-xl font-bold ml-auto block shadow-md hover:bg-blue-700 transition-colors"
                    >
                      Registrar Feedback
                    </button>
                  </div>
                )}
                <div className="space-y-6">
                  {operator.feedbacks.length === 0 ? (
                    <div className="py-20 text-center text-gray-400 italic">Sem feedbacks registrados.</div>
                  ) : (
                    operator.feedbacks.map(f => (
                      <div key={f.id} className="relative group">
                        {/* Box Supervisor */}
                        <div className="p-5 border rounded-2xl bg-gray-50 flex gap-4 relative z-10">
                          <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center shrink-0">
                            <MessageSquare size={18} className="text-blue-600" />
                          </div>
                          <div className="flex-1">
                            <div className="flex justify-between mb-2 text-xs font-bold uppercase text-gray-400">
                              <span>{f.supervisorName}</span>
                              <span>{f.date}</span>
                            </div>
                            {editingFeedback === f.id ? (
                              <div className="space-y-2">
                                <textarea
                                  value={editFeedbackText}
                                  onChange={(e) => setEditFeedbackText(e.target.value)}
                                  className="w-full p-3 border rounded-xl text-sm focus:ring-2 focus:ring-blue-500/20 outline-none resize-none bg-white"
                                  rows={4}
                                />
                                <div className="flex justify-end gap-2">
                                  <button
                                    onClick={() => setEditingFeedback(null)}
                                    className="px-3 py-1.5 text-xs font-bold text-gray-500 hover:bg-gray-200 rounded-lg flex items-center gap-1"
                                  >
                                    <X size={14} /> Cancelar
                                  </button>
                                  <button
                                    onClick={() => handleSaveEditedFeedback(f.id)}
                                    className="px-3 py-1.5 text-xs font-bold bg-green-600 text-white hover:bg-green-700 rounded-lg flex items-center gap-1"
                                  >
                                    <Check size={14} /> Salvar
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <p className="text-sm text-gray-800 leading-relaxed whitespace-pre-wrap">{f.comment}</p>
                            )}
                          </div>

                          {/* Botões de Ação para Supervisor */}
                          {userRole === Role.SUPERVISOR && !editingFeedback && (
                            <div className="absolute top-4 right-4 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                              <button
                                onClick={() => handleStartEditFeedback(f)}
                                className="p-1.5 text-gray-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                                title="Editar Feedback"
                              >
                                <Edit size={16} />
                              </button>
                              <button
                                onClick={() => handleDeleteFeedback(f.id)}
                                className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                                title="Excluir Feedback"
                              >
                                <Trash2 size={16} />
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Linha de conexão */}
                        <div className="absolute left-10 top-14 bottom-0 w-px bg-gray-200 z-0"></div>

                        {/* Box Resposta Operador */}
                        <div className="ml-12 mt-3 p-4 bg-white border border-l-4 border-l-blue-500 rounded-r-xl rounded-bl-xl shadow-sm relative z-10">
                          {f.operatorResponse ? (
                            <div className="flex gap-3">
                              <div className="w-8 h-8 rounded-full bg-blue-600 text-white flex items-center justify-center shrink-0 shadow-md">
                                <User size={14} />
                              </div>
                              <div className="flex-1">
                                <p className="text-[10px] font-black text-blue-600 uppercase mb-1 tracking-wider">Resposta do Colaborador</p>
                                <p className="text-sm text-gray-700 leading-relaxed">{f.operatorResponse}</p>
                              </div>
                            </div>
                          ) : (
                            userRole === Role.OPERATOR ? (
                              <div className="space-y-3">
                                <div className="flex items-center gap-2 mb-1">
                                  <div className="w-6 h-6 rounded-full bg-gray-200 flex items-center justify-center">
                                    <User size={12} className="text-gray-500" />
                                  </div>
                                  <p className="text-[10px] font-black text-gray-400 uppercase tracking-wider">Sua Resposta</p>
                                </div>
                                <textarea
                                  className="w-full p-3 border rounded-lg text-sm bg-gray-50 focus:bg-white focus:ring-2 focus:ring-blue-500/20 outline-none transition-all resize-none"
                                  placeholder="Escreva sua resposta, justificativa ou plano de ação..."
                                  rows={2}
                                  value={replyDrafts[f.id] || ''}
                                  onChange={(e) => setReplyDrafts({ ...replyDrafts, [f.id]: e.target.value })}
                                />
                                <div className="flex justify-end">
                                  <button
                                    onClick={() => handleSendResponse(f.id)}
                                    disabled={!replyDrafts[f.id]?.trim()}
                                    className="flex items-center gap-2 text-xs font-bold bg-blue-600 text-white px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                                  >
                                    <Send size={12} /> Enviar Resposta
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="flex items-center gap-2 text-gray-400 italic text-xs py-2">
                                <Clock size={14} />
                                Aguardando resposta do colaborador.
                              </div>
                            )
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {activeTab === 'documents' && (
              <div className="space-y-6">
                <div className="flex justify-between items-center">
                  <h4 className="font-bold text-lg">Documentos e Arquivos</h4>
                  <div className="relative">
                    {(userRole === Role.SUPERVISOR || true) && (
                      <>
                        <input
                          type="file"
                          ref={fileInputRef}
                          className="hidden"
                          accept=".pdf,.doc,.docx,.webp,.jpg,.jpeg,.png"
                          onChange={handleFileUpload}
                        />
                        <button
                          onClick={() => fileInputRef.current?.click()}
                          className="flex items-center gap-2 px-4 py-2 bg-slate-100 hover:bg-slate-200 rounded-xl text-sm font-bold transition-colors"
                        >
                          <Upload size={18} /> Novo Anexo
                        </button>
                      </>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {(operator.documents || []).length === 0 ? (
                    <div className="col-span-full py-20 text-center text-gray-400 italic">
                      <FileText className="mx-auto mb-2 opacity-20" size={48} />
                      Nenhum documento anexado ao perfil.
                    </div>
                  ) : (
                    (operator.documents || []).map(doc => (
                      <div key={doc.id} className="p-4 border rounded-2xl flex items-center justify-between group bg-white hover:border-blue-200 transition-colors">
                        <div className="flex items-center gap-4">
                          <div className={`p-2 rounded-lg ${['DOC', 'DOCX'].includes(doc.type) ? 'bg-blue-50 text-blue-600' : 'bg-red-50 text-red-600'}`}>
                            <FileText size={20} />
                          </div>
                          <div>
                            <p className="text-sm font-bold truncate max-w-[150px]">{doc.name}</p>
                            <p className="text-[10px] text-gray-400 uppercase font-bold">{doc.type} • {doc.date}</p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => handleDownloadDocument(doc)}
                            className="p-2 text-gray-400 hover:text-blue-600"
                            title="Baixar / Visualizar Documento"
                          >
                            <Download size={18} />
                          </button>
                          {userRole === Role.SUPERVISOR && (
                            <button
                              className="p-2 text-gray-400 hover:text-red-600"
                              onClick={() => handleDeleteDocument(doc.id)}
                              title="Excluir Documento"
                            >
                              <Trash2 size={18} />
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {modalKPI &&
        createPortal(
          <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-150">
            <div className="bg-white rounded-2xl w-full max-w-md shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
              <div className="p-5 border-b flex justify-between items-center bg-slate-900 text-white">
                <div>
                  <h3 className="font-black text-base">
                    {editingKPI ? 'Editar Indicadores' : 'Lançar Indicadores'}
                  </h3>
                  <p className="text-[11px] text-slate-300">
                    {operator.name} (#{operator.registration})
                  </p>
                </div>
                <button onClick={() => setModalKPI(false)} className="text-slate-400 hover:text-white">
                  <X size={20} />
                </button>
              </div>
              <form onSubmit={handleSaveKPI} className="p-6 space-y-4">
                <div>
                  <label className="text-xs font-bold text-slate-500 block mb-1.5 uppercase">
                    Mês e Ano de Referência
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <select
                      className="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-800 focus:ring-2 focus:ring-blue-500/20 outline-none"
                      value={Number((kpiForm.month || getCurrentYearMonth()).split('-')[1])}
                      onChange={e => {
                        const yr = (kpiForm.month || getCurrentYearMonth()).split('-')[0];
                        const mn = String(e.target.value).padStart(2, '0');
                        setKpiForm({ ...kpiForm, month: `${yr}-${mn}` });
                      }}
                    >
                      {MONTHS.map((m, idx) => (
                        <option key={m} value={idx + 1}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <select
                      className="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-bold text-slate-800 focus:ring-2 focus:ring-blue-500/20 outline-none"
                      value={Number((kpiForm.month || getCurrentYearMonth()).split('-')[0])}
                      onChange={e => {
                        const yr = e.target.value;
                        const mn = (kpiForm.month || getCurrentYearMonth()).split('-')[1] || '01';
                        setKpiForm({ ...kpiForm, month: `${yr}-${mn}` });
                      }}
                    >
                      {[2024, 2025, 2026, 2027].map(y => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <label className="text-xs font-bold text-slate-500 block mb-1 uppercase">TMA (Tempo Médio)</label>
                    <input
                      type="text"
                      autoFocus
                      placeholder="Ex: 00:04:15 (deixe em branco se não houver)"
                      className="w-full border border-slate-300 rounded-xl p-2.5 text-sm focus:ring-2 focus:ring-blue-500/20 outline-none font-mono font-bold"
                      value={kpiForm.tma}
                      onChange={e => setKpiForm({ ...kpiForm, tma: e.target.value })}
                    />
                    <p className="text-[10px] text-slate-400 mt-1">Ex: 00:04:30. Deixe vazio para não contabilizar.</p>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="text-xs font-bold text-slate-500 block mb-1 uppercase">NPS (0-100)</label>
                      <input
                        type="number"
                        step="0.1"
                        max="100"
                        min="0"
                        className="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-bold focus:ring-2 focus:ring-blue-500/20 outline-none"
                        value={kpiForm.nps}
                        onChange={e => setKpiForm({ ...kpiForm, nps: e.target.value })}
                        placeholder="-"
                      />
                    </div>
                    <div>
                      <label className="text-xs font-bold text-slate-500 block mb-1 uppercase">Monitoria (%)</label>
                      <input
                        type="number"
                        step="0.1"
                        max="100"
                        min="0"
                        className="w-full border border-slate-300 rounded-xl p-2.5 text-sm font-bold focus:ring-2 focus:ring-blue-500/20 outline-none"
                        value={kpiForm.monitoria}
                        onChange={e => setKpiForm({ ...kpiForm, monitoria: e.target.value })}
                        placeholder="-"
                      />
                    </div>
                  </div>
                </div>
                <button
                  type="submit"
                  className="w-full bg-blue-600 text-white py-3 rounded-xl font-bold mt-2 shadow-lg hover:bg-blue-700 transition-all active:scale-95"
                >
                  {editingKPI ? 'Salvar Alterações' : 'Confirmar Lançamento'}
                </button>
              </form>
            </div>
          </div>,
          document.body
        )}

      {accessModalOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl w-full max-w-sm shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200">
            <div className="bg-slate-900 p-6 text-white">
              <div className="flex items-center gap-3 mb-2">
                <div className="p-2 bg-blue-600 rounded-lg">
                  <Lock size={20} />
                </div>
                <h3 className="font-bold text-lg">Gerar Credenciais</h3>
              </div>
              <p className="text-xs text-slate-400">
                Crie um login e senha para que <strong>{operator.name}</strong> possa acessar o painel.
              </p>
            </div>

            <form onSubmit={handleCreateAccess} className="p-6 pt-8 space-y-4">
              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-gray-400">Login (Matrícula)</label>
                <div className="bg-gray-100 p-3 rounded-xl border border-gray-200 font-mono text-sm font-bold text-gray-600 select-none">
                  {operator.registration}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] font-black uppercase text-gray-400">Definir Senha de Acesso</label>
                <input
                  type="text"
                  autoFocus
                  className="w-full border-2 border-blue-100 focus:border-blue-500 rounded-xl p-3 font-mono text-lg font-bold text-gray-800 outline-none transition-colors"
                  placeholder="Ex: 123456"
                  value={newPassword}
                  onChange={e => setNewPassword(e.target.value)}
                />
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={isCreatingAccess}
                  className="w-full bg-blue-600 hover:bg-blue-700 text-white py-3 rounded-xl font-bold shadow-lg shadow-blue-500/20 active:scale-95 transition-all disabled:opacity-70 flex items-center justify-center gap-2"
                >
                  {isCreatingAccess ? 'Criando...' : 'Confirmar e Criar Acesso'}
                </button>
                <button
                  type="button"
                  onClick={() => setAccessModalOpen(false)}
                  className="w-full mt-2 py-3 text-xs font-bold text-gray-400 hover:text-gray-600"
                >
                  Cancelar
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default OperatorDetail;
import React, { useState, useEffect, useCallback } from 'react';
import {
    BarChart,
    Bar,
    XAxis,
    YAxis,
    CartesianGrid,
    Tooltip,
    ResponsiveContainer,
    RadarChart,
    PolarGrid,
    PolarAngleAxis,
    PolarRadiusAxis,
    Radar,
    Legend,
    Cell,
    LineChart,
    Line
} from 'recharts';
import {
    Download,
    BarChart3,
    Filter,
    Calendar,
    Users,
    User,
    TrendingUp,
    Award,
    FileSpreadsheet
} from 'lucide-react';
import { PerformanceEvaluation, EVALUATION_CRITERIA_CONFIG, Operator } from '../types';
import { useAuth } from '../AuthContext';
import { EVALUATION_SELECT_COLS, evaluationsByRangeCache } from '../utils';

interface EvaluationDashboardProps {
    operators: Operator[];
}

const COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'];
const SCORE_COLORS = {
    5: '#10b981',
    4: '#22c55e',
    3: '#f59e0b',
    2: '#f97316',
    1: '#ef4444'
};

const EvaluationDashboard: React.FC<EvaluationDashboardProps> = ({ operators }) => {
    const { supabase } = useAuth();

    // Estado dos filtros
    const [startDate, setStartDate] = useState(() => {
        const now = new Date();
        now.setMonth(now.getMonth() - 6);
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    });
    const [endDate, setEndDate] = useState(() => {
        const now = new Date();
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    });
    const [selectedOperatorFilter, setSelectedOperatorFilter] = useState('all');

    // Estado dos dados
    const [allEvaluations, setAllEvaluations] = useState<PerformanceEvaluation[]>([]);
    const [isLoading, setIsLoading] = useState(true);

    // Carregar avaliações do período filtrado (projeção explícita + limite + cache em memória)
    const loadAllEvaluations = useCallback(async () => {
        if (!supabase) return;

        const cacheKey = `${startDate}|${endDate}|${selectedOperatorFilter}`;
        const cached = evaluationsByRangeCache.get(cacheKey);
        if (cached && Date.now() < cached.expiresAt) {
            setAllEvaluations(cached.data);
            setIsLoading(false);
            return;
        }

        setIsLoading(true);
        try {
            let query = supabase
                .from('performance_evaluations')
                .select(EVALUATION_SELECT_COLS)
                .gte('period', startDate)
                .lte('period', endDate);

            if (selectedOperatorFilter !== 'all') {
                query = query.eq('operator_registration', selectedOperatorFilter);
            }

            const { data, error } = await query
                .order('period', { ascending: true })
                .limit(500);

            if (error) throw error;
            const list = (data as any) || [];
            evaluationsByRangeCache.set(cacheKey, { data: list, expiresAt: Date.now() + 120000 });
            setAllEvaluations(list);
        } catch (err) {
            console.error('Erro ao carregar avaliações:', err);
        } finally {
            setIsLoading(false);
        }
    }, [supabase, startDate, endDate, selectedOperatorFilter]);

    // OTIMIZAÇÃO: Debounce de 500ms para evitar fetch a cada mudança de filtro
    useEffect(() => {
        const timer = setTimeout(() => {
            loadAllEvaluations();
        }, 500);
        return () => clearTimeout(timer);
    }, [loadAllEvaluations]);

    // Calcular dados para os gráficos
    const criteriaAverages = EVALUATION_CRITERIA_CONFIG.map(c => {
        const values = allEvaluations
            .map(ev => (ev as any)[c.key])
            .filter(v => v !== null && v !== undefined) as number[];
        const avg = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0;
        return {
            criterio: c.label.split(' ').slice(0, 2).join(' '),
            fullLabel: c.label,
            media: Number(avg.toFixed(2)),
            total: values.length
        };
    });

    // Dados por operador
    const operatorAverages = operators
        .filter(op => op.active)
        .map(op => {
            const opEvals = allEvaluations.filter(ev => ev.operator_registration === op.registration);
            if (opEvals.length === 0) return null;

            const allScores: number[] = [];
            opEvals.forEach(ev => {
                EVALUATION_CRITERIA_CONFIG.forEach(c => {
                    const val = (ev as any)[c.key];
                    if (val) allScores.push(val);
                });
                if (ev.nota_tma) allScores.push(ev.nota_tma);
                if (ev.nota_nps) allScores.push(ev.nota_nps);
                if (ev.nota_monitoria) allScores.push(ev.nota_monitoria);
            });

            const avg = allScores.length > 0 ? allScores.reduce((a, b) => a + b, 0) / allScores.length : 0;
            return {
                nome: op.name.split(' ')[0],
                fullName: op.name,
                registration: op.registration,
                media: Number(avg.toFixed(2)),
                avaliacoes: opEvals.length
            };
        })
        .filter(Boolean)
        .sort((a: any, b: any) => b.media - a.media);

    // Dados para radar (média geral de todos critérios)
    const radarData = EVALUATION_CRITERIA_CONFIG.map(c => {
        const values = allEvaluations
            .map(ev => (ev as any)[c.key])
            .filter(v => v !== null && v !== undefined) as number[];
        return {
            criterio: c.label.split(' ').slice(0, 2).join(' '),
            valor: values.length > 0 ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)) : 0,
            max: 5
        };
    });

    // KPIs automáticos
    const kpiData = [
        {
            nome: 'TMA',
            media: allEvaluations.length > 0
                ? Number((allEvaluations.filter(e => e.nota_tma).reduce((a, b) => a + (b.nota_tma || 0), 0) / allEvaluations.filter(e => e.nota_tma).length).toFixed(2))
                : 0
        },
        {
            nome: 'NPS',
            media: allEvaluations.length > 0
                ? Number((allEvaluations.filter(e => e.nota_nps).reduce((a, b) => a + (b.nota_nps || 0), 0) / allEvaluations.filter(e => e.nota_nps).length).toFixed(2))
                : 0
        },
        {
            nome: 'Monitoria',
            media: allEvaluations.length > 0
                ? Number((allEvaluations.filter(e => e.nota_monitoria).reduce((a, b) => a + (b.nota_monitoria || 0), 0) / allEvaluations.filter(e => e.nota_monitoria).length).toFixed(2))
                : 0
        }
    ];

    // Evolução mensal
    const monthlyData = Array.from(new Set(allEvaluations.map(e => e.period)))
        .sort()
        .map(period => {
            const monthEvals = allEvaluations.filter(e => e.period === period);
            const scores: number[] = [];
            monthEvals.forEach(ev => {
                EVALUATION_CRITERIA_CONFIG.forEach(c => {
                    const val = (ev as any)[c.key];
                    if (val) scores.push(val);
                });
            });
            const avg = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
            return {
                periodo: new Date(period + '-01').toLocaleDateString('pt-BR', { month: 'short', year: '2-digit' }),
                media: Number(avg.toFixed(2)),
                avaliacoes: monthEvals.length
            };
        });

    // Exportar para Excel (CSV)
    const exportToExcel = () => {
        if (allEvaluations.length === 0) {
            alert('Nenhuma avaliação para exportar!');
            return;
        }

        // Cabeçalhos
        const headers = [
            'Período',
            'Operador',
            'Matrícula',
            'Avaliador',
            'Data Avaliação',
            ...EVALUATION_CRITERIA_CONFIG.map(c => c.label),
            'Nota TMA (Auto)',
            'Nota NPS (Auto)',
            'Nota Monitoria (Auto)',
            'Média Geral',
            'Pontos Fortes',
            'Pontos de Melhoria',
            'Plano de Desenvolvimento'
        ];

        // Linhas de dados
        const rows = allEvaluations.map(ev => {
            const operador = operators.find(op => op.registration === ev.operator_registration);
            const scores = [
                ev.assiduidade, ev.qualidade_atendimento, ev.procedimentos,
                ev.conhecimento_tecnico, ev.produtividade, ev.organizacao,
                ev.comportamento, ev.trabalho_equipe, ev.adaptabilidade,
                ev.autonomia, ev.nota_tma, ev.nota_nps, ev.nota_monitoria
            ].filter(s => s !== null) as number[];
            const mediaGeral = scores.length > 0 ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2) : '-';

            return [
                ev.period,
                operador?.name || 'N/A',
                ev.operator_registration,
                ev.evaluator_name,
                ev.created_at ? new Date(ev.created_at).toLocaleDateString('pt-BR') : '',
                ev.assiduidade || '',
                ev.qualidade_atendimento || '',
                ev.procedimentos || '',
                ev.conhecimento_tecnico || '',
                ev.produtividade || '',
                ev.organizacao || '',
                ev.comportamento || '',
                ev.trabalho_equipe || '',
                ev.adaptabilidade || '',
                ev.autonomia || '',
                ev.nota_tma || '',
                ev.nota_nps || '',
                ev.nota_monitoria || '',
                mediaGeral,
                `"${(ev.pontos_fortes || '').replace(/"/g, '""')}"`,
                `"${(ev.pontos_melhoria || '').replace(/"/g, '""')}"`,
                `"${(ev.plano_desenvolvimento || '').replace(/"/g, '""')}"`
            ];
        });

        // Criar CSV
        const BOM = '\uFEFF';
        const csvContent = BOM + [
            headers.join(';'),
            ...rows.map(row => row.join(';'))
        ].join('\n');

        // Download
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `avaliacoes_desempenho_${startDate}_a_${endDate}.csv`;
        link.click();
    };

    // Estatísticas gerais
    const totalAvaliacoes = allEvaluations.length;
    const operadoresAvaliados = new Set(allEvaluations.map(e => e.operator_registration)).size;
    const mediaGeral = allEvaluations.length > 0
        ? Number((allEvaluations.reduce((acc, ev) => {
            const scores = [
                ev.assiduidade, ev.qualidade_atendimento, ev.procedimentos,
                ev.conhecimento_tecnico, ev.produtividade, ev.organizacao,
                ev.comportamento, ev.trabalho_equipe, ev.adaptabilidade,
                ev.autonomia, ev.nota_tma, ev.nota_nps, ev.nota_monitoria
            ].filter(s => s !== null) as number[];
            return acc + (scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0);
        }, 0) / allEvaluations.length).toFixed(2))
        : 0;

    if (isLoading) {
        return (
            <div className="flex items-center justify-center py-20">
                <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            </div>
        );
    }

    return (
        <div className="space-y-6 animate-fade-in-up">
            {/* Header com Filtros */}
            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3">
                        <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center ring-1 ring-blue-500/20">
                            <BarChart3 size={22} />
                        </div>
                        <div>
                            <h3 className="font-extrabold text-slate-900 text-base">Dashboard Analítico de Avaliações</h3>
                            <p className="text-xs text-slate-500">Visão consolidada de competências e scores de 1.0 a 5.0</p>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5">
                            <User size={15} className="text-slate-400" />
                            <select
                                value={selectedOperatorFilter}
                                onChange={(e) => setSelectedOperatorFilter(e.target.value)}
                                className="bg-transparent text-xs sm:text-sm font-semibold text-slate-700 outline-none cursor-pointer max-w-[180px]"
                            >
                                <option value="all">Toda Equipe</option>
                                {operators
                                    .filter(op => op.active)
                                    .sort((a, b) => a.name.localeCompare(b.name))
                                    .map(op => (
                                        <option key={op.registration} value={op.registration}>
                                            {op.name}
                                        </option>
                                    ))
                                }
                            </select>
                        </div>

                        <div className="flex items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5">
                            <Calendar size={15} className="text-slate-400" />
                            <input
                                type="month"
                                value={startDate}
                                onChange={(e) => setStartDate(e.target.value)}
                                className="bg-transparent text-xs sm:text-sm font-semibold text-slate-700 outline-none cursor-pointer"
                            />
                            <span className="text-xs text-slate-400 font-bold">até</span>
                            <input
                                type="month"
                                value={endDate}
                                onChange={(e) => setEndDate(e.target.value)}
                                className="bg-transparent text-xs sm:text-sm font-semibold text-slate-700 outline-none cursor-pointer"
                            />
                        </div>

                        <button
                            onClick={exportToExcel}
                            className="flex items-center gap-2 px-4 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white rounded-xl font-bold text-xs sm:text-sm shadow-md shadow-emerald-600/20 active:scale-95 transition-all cursor-pointer"
                        >
                            <FileSpreadsheet size={16} />
                            Exportar Planilha
                        </button>
                    </div>
                </div>
            </div>

            {/* Cards de Estatísticas */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm relative overflow-hidden">
                    <div className="absolute top-0 left-0 right-0 h-1 bg-blue-500" />
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-400 uppercase tracking-wider">
                        <Calendar size={15} className="text-blue-500" />
                        Avaliações
                    </div>
                    <p className="text-3xl font-extrabold text-slate-900 mt-2">{totalAvaliacoes}</p>
                    <p className="text-[11px] text-slate-400 mt-1">no período filtrado</p>
                </div>

                <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm relative overflow-hidden">
                    <div className="absolute top-0 left-0 right-0 h-1 bg-emerald-500" />
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-400 uppercase tracking-wider">
                        <Users size={15} className="text-emerald-500" />
                        Colaboradores
                    </div>
                    <p className="text-3xl font-extrabold text-slate-900 mt-2">{operadoresAvaliados}</p>
                    <p className="text-[11px] text-slate-400 mt-1">avaliados</p>
                </div>

                <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm relative overflow-hidden">
                    <div className="absolute top-0 left-0 right-0 h-1 bg-amber-500" />
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-400 uppercase tracking-wider">
                        <TrendingUp size={15} className="text-amber-500" />
                        Média Geral
                    </div>
                    <p className="text-3xl font-extrabold text-slate-900 mt-2">{mediaGeral}</p>
                    <p className="text-[11px] text-slate-400 mt-1">escala de 1 a 5.0</p>
                </div>

                <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm relative overflow-hidden">
                    <div className="absolute top-0 left-0 right-0 h-1 bg-indigo-500" />
                    <div className="flex items-center gap-2 text-xs font-bold text-slate-400 uppercase tracking-wider">
                        <Award size={15} className="text-indigo-500" />
                        Competências
                    </div>
                    <p className="text-3xl font-extrabold text-slate-900 mt-2">13</p>
                    <p className="text-[11px] text-slate-400 mt-1">itens por avaliação</p>
                </div>
            </div>

            {allEvaluations.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-12 sm:p-16 text-center">
                    <BarChart3 size={44} className="mx-auto text-slate-300 mb-4" />
                    <h3 className="font-bold text-slate-800 text-base">Nenhuma avaliação encontrada</h3>
                    <p className="text-xs sm:text-sm text-slate-400 mt-1">Ajuste os filtros de período ou operador acima</p>
                </div>
            ) : (
                <>
                    {/* Gráficos em Grid */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                        {/* Radar - Média por Critério */}
                        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6">
                            <h4 className="font-extrabold text-slate-900 text-sm mb-4">Média por Critério (Radar)</h4>
                            <ResponsiveContainer width="100%" height={300}>
                                <RadarChart data={radarData}>
                                    <PolarGrid strokeDasharray="3 3" />
                                    <PolarAngleAxis dataKey="criterio" tick={{ fontSize: 10 }} />
                                    <PolarRadiusAxis angle={30} domain={[0, 5]} tick={{ fontSize: 10 }} />
                                    <Radar
                                        name="Média"
                                        dataKey="valor"
                                        stroke="#3b82f6"
                                        fill="#3b82f6"
                                        fillOpacity={0.5}
                                    />
                                    <Tooltip />
                                </RadarChart>
                            </ResponsiveContainer>
                        </div>

                        {/* Barras - Critérios */}
                        <div className="bg-white rounded-2xl border shadow-sm p-6">
                            <h4 className="font-bold text-gray-900 mb-4">Desempenho por Critério</h4>
                            <ResponsiveContainer width="100%" height={300}>
                                <BarChart data={criteriaAverages} layout="vertical">
                                    <CartesianGrid strokeDasharray="3 3" />
                                    <XAxis type="number" domain={[0, 5]} tick={{ fontSize: 10 }} />
                                    <YAxis dataKey="criterio" type="category" width={80} tick={{ fontSize: 9 }} />
                                    <Tooltip
                                        formatter={(value: number) => [value.toFixed(2), 'Média']}
                                        labelFormatter={(label) => criteriaAverages.find(c => c.criterio === label)?.fullLabel || label}
                                    />
                                    <Bar dataKey="media" radius={[0, 4, 4, 0]}>
                                        {criteriaAverages.map((entry, index) => (
                                            <Cell
                                                key={`cell-${index}`}
                                                fill={entry.media >= 4 ? '#10b981' : entry.media >= 3 ? '#f59e0b' : '#ef4444'}
                                            />
                                        ))}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        </div>

                        {/* Ranking de Operadores */}
                        <div className="bg-white rounded-2xl border shadow-sm p-6">
                            <h4 className="font-bold text-gray-900 mb-4">Ranking de Operadores</h4>
                            <ResponsiveContainer width="100%" height={300}>
                                <BarChart data={operatorAverages.slice(0, 10)} layout="vertical">
                                    <CartesianGrid strokeDasharray="3 3" />
                                    <XAxis type="number" domain={[0, 5]} tick={{ fontSize: 10 }} />
                                    <YAxis dataKey="nome" type="category" width={70} tick={{ fontSize: 10 }} />
                                    <Tooltip
                                        formatter={(value: number, name: string, props: any) => [
                                            `${value.toFixed(2)} (${props.payload.avaliacoes} aval.)`,
                                            'Média'
                                        ]}
                                        labelFormatter={(label) => operatorAverages.find((o: any) => o.nome === label)?.fullName || label}
                                    />
                                    <Bar dataKey="media" radius={[0, 4, 4, 0]}>
                                        {(operatorAverages as any[]).slice(0, 10).map((entry, index) => (
                                            <Cell
                                                key={`cell-${index}`}
                                                fill={COLORS[index % COLORS.length]}
                                            />
                                        ))}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        </div>

                        {/* KPIs Automáticos */}
                        <div className="bg-white rounded-2xl border shadow-sm p-6">
                            <h4 className="font-bold text-gray-900 mb-4">Indicadores Automáticos (KPIs)</h4>
                            <ResponsiveContainer width="100%" height={300}>
                                <BarChart data={kpiData}>
                                    <CartesianGrid strokeDasharray="3 3" />
                                    <XAxis dataKey="nome" tick={{ fontSize: 12 }} />
                                    <YAxis domain={[0, 5]} tick={{ fontSize: 10 }} />
                                    <Tooltip formatter={(value: number) => [value.toFixed(2), 'Média']} />
                                    <Bar dataKey="media" radius={[4, 4, 0, 0]}>
                                        {kpiData.map((entry, index) => (
                                            <Cell
                                                key={`cell-${index}`}
                                                fill={entry.media >= 4 ? '#10b981' : entry.media >= 3 ? '#f59e0b' : '#ef4444'}
                                            />
                                        ))}
                                    </Bar>
                                </BarChart>
                            </ResponsiveContainer>
                        </div>
                    </div>

                    {/* Evolução Mensal */}
                    {monthlyData.length > 1 && (
                        <div className="bg-white rounded-2xl border shadow-sm p-6">
                            <h4 className="font-bold text-gray-900 mb-4">Evolução Mensal da Média</h4>
                            <ResponsiveContainer width="100%" height={250}>
                                <LineChart data={monthlyData}>
                                    <CartesianGrid strokeDasharray="3 3" />
                                    <XAxis dataKey="periodo" tick={{ fontSize: 11 }} />
                                    <YAxis domain={[0, 5]} tick={{ fontSize: 10 }} />
                                    <Tooltip
                                        formatter={(value: number, name: string, props: any) => [
                                            `${value.toFixed(2)} (${props.payload.avaliacoes} aval.)`,
                                            'Média'
                                        ]}
                                    />
                                    <Line
                                        type="monotone"
                                        dataKey="media"
                                        stroke="#3b82f6"
                                        strokeWidth={3}
                                        dot={{ fill: '#3b82f6', strokeWidth: 2, r: 5 }}
                                        activeDot={{ r: 7 }}
                                    />
                                </LineChart>
                            </ResponsiveContainer>
                        </div>
                    )}

                    {/* Tabela Resumo */}
                    <div className="bg-white rounded-2xl border shadow-sm p-6">
                        <h4 className="font-bold text-gray-900 mb-4">Resumo por Operador</h4>
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead>
                                    <tr className="border-b">
                                        <th className="text-left py-3 px-4 font-bold text-gray-600">Operador</th>
                                        <th className="text-center py-3 px-2 font-bold text-gray-600">Avaliações</th>
                                        <th className="text-center py-3 px-2 font-bold text-gray-600">Média</th>
                                        {EVALUATION_CRITERIA_CONFIG.slice(0, 5).map(c => (
                                            <th key={c.key} className="text-center py-3 px-2 font-bold text-gray-600 text-[10px]">
                                                {c.label.split(' ')[0]}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody>
                                    {(operatorAverages as any[]).map((op, i) => {
                                        const opEvals = allEvaluations.filter(e => String(e.operator_registration).trim() === String(op.registration).trim());
                                        return (
                                            <tr key={op.registration} className="border-b hover:bg-gray-50">
                                                <td className="py-3 px-4 font-medium text-gray-900">{op.fullName}</td>
                                                <td className="text-center py-3 px-2">{op.avaliacoes}</td>
                                                <td className="text-center py-3 px-2">
                                                    <span className={`px-2 py-1 rounded-lg font-bold text-white text-xs ${op.media >= 4 ? 'bg-green-500' : op.media >= 3 ? 'bg-yellow-500' : 'bg-red-500'
                                                        }`}>
                                                        {op.media}
                                                    </span>
                                                </td>
                                                {EVALUATION_CRITERIA_CONFIG.slice(0, 5).map(c => {
                                                    const vals = opEvals.map(e => (e as any)[c.key]).filter(Boolean) as number[];
                                                    const avg = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
                                                    return (
                                                        <td key={c.key} className="text-center py-3 px-2 text-xs">
                                                            {avg > 0 ? avg.toFixed(1) : '-'}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </>
            )}
        </div>
    );
};

export default EvaluationDashboard;

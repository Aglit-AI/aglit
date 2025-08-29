import React, { useState } from 'react';
import { Plus, Calendar, Zap, Play, Pause, Edit, Trash2, Save, X, Clock, Mail, Users, GitBranch } from 'lucide-react';
import { BrandIcon } from '../components/BrandIcon';
import { PageLayout } from '../components/PageLayout';

interface Task {
  id: string;
  name: string;
  description: string;
  type: 'recurring' | 'trigger';
  status: 'active' | 'paused';
  workflow: string;
  tools: string[];
  schedule?: string; // For recurring tasks
  trigger?: string; // For trigger-based tasks
  lastRun?: string;
  nextRun?: string;
}

interface TasksPageProps {
  onNavigate?: (view: string) => void;
  className?: string;
}

export function TasksPage({ onNavigate, className = "" }: TasksPageProps) {
  const [tasks, setTasks] = useState<Task[]>([
    {
      id: '1',
      name: 'Candidate Interview Scheduling',
      description: 'Automatically schedule interviews when candidates are added to Greenhouse',
      type: 'trigger',
      status: 'active',
      workflow: `1. Monitor Greenhouse for new candidate applications
2. Extract candidate details and position information
3. Check interviewer availability across calendars
4. Send calendar invites to all participants
5. Send confirmation email to candidate`,
      tools: ['Greenhouse', 'Google Calendar', 'Gmail'],
      trigger: 'New candidate application in Greenhouse',
      lastRun: '2 hours ago',
      nextRun: 'When triggered'
    },
    {
      id: '2',
      name: 'Weekly Progress Report',
      description: 'Track Linear ticket progress and draft executive summary',
      type: 'recurring',
      status: 'active',
      workflow: `1. Query Linear API for tickets with recent activity
2. Filter tickets by priority and assignee
3. Generate progress summary with metrics
4. Draft email with key highlights and blockers
5. Send to executive team distribution list`,
      tools: ['Linear', 'Gmail', 'Data Analysis'],
      schedule: 'Every Friday at 5:00 PM',
      lastRun: 'Last Friday',
      nextRun: 'This Friday at 5:00 PM'
    },
    {
      id: '3',
      name: 'Customer Support Escalation',
      description: 'Escalate high-priority support tickets automatically',
      type: 'trigger',
      status: 'paused',
      workflow: `1. Monitor support tickets for escalation criteria
2. Check ticket priority and response time
3. Assign to senior support engineer
4. Send notification to team lead
5. Update ticket status and add escalation note`,
      tools: ['Zendesk', 'Slack', 'PagerDuty'],
      trigger: 'High-priority ticket without response for 2 hours',
      lastRun: '1 day ago',
      nextRun: 'When triggered'
    },
    {
      id: '4',
      name: 'Monthly Budget Review',
      description: 'Generate monthly spending analysis and alert stakeholders',
      type: 'recurring',
      status: 'active',
      workflow: `1. Pull spending data from accounting systems
2. Compare against budget allocations
3. Identify variances and trends
4. Generate detailed report with charts
5. Send to finance team and department heads`,
      tools: ['QuickBooks', 'Excel', 'Gmail', 'Data Visualization'],
      schedule: 'First Monday of each month at 9:00 AM',
      lastRun: 'Last month',
      nextRun: 'Next Monday at 9:00 AM'
    }
  ]);
  
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [newTask, setNewTask] = useState({
    name: '',
    description: '',
    type: 'trigger' as 'recurring' | 'trigger',
    workflow: '',
    tools: [] as string[],
    schedule: '',
    trigger: ''
  });

  const availableTools = [
    'Greenhouse', 'Google Calendar', 'Gmail', 'Linear', 'Slack', 
    'Zendesk', 'PagerDuty', 'QuickBooks', 'Excel', 'Data Analysis',
    'Data Visualization', 'GitHub', 'JIRA', 'Notion'
  ];

  const handleCreateTask = () => {
    if (newTask.name.trim() && newTask.description.trim() && newTask.workflow.trim()) {
      const task: Task = {
        id: Date.now().toString(),
        name: newTask.name.trim(),
        description: newTask.description.trim(),
        type: newTask.type,
        status: 'active',
        workflow: newTask.workflow.trim(),
        tools: newTask.tools,
        schedule: newTask.type === 'recurring' ? newTask.schedule : undefined,
        trigger: newTask.type === 'trigger' ? newTask.trigger : undefined,
        lastRun: 'Never',
        nextRun: newTask.type === 'recurring' ? 'Next scheduled run' : 'When triggered'
      };
      setTasks(prev => [...prev, task]);
      setNewTask({ name: '', description: '', type: 'trigger', workflow: '', tools: [], schedule: '', trigger: '' });
      setShowCreateModal(false);
    }
  };

  const handleEditTask = (task: Task) => {
    setEditingTask(task);
    setNewTask({
      name: task.name,
      description: task.description,
      type: task.type,
      workflow: task.workflow,
      tools: task.tools,
      schedule: task.schedule || '',
      trigger: task.trigger || ''
    });
    setShowCreateModal(true);
  };

  const handleUpdateTask = () => {
    if (editingTask && newTask.name.trim() && newTask.description.trim() && newTask.workflow.trim()) {
      setTasks(prev => prev.map(task => 
        task.id === editingTask.id 
          ? {
              ...task,
              name: newTask.name.trim(),
              description: newTask.description.trim(),
              type: newTask.type,
              workflow: newTask.workflow.trim(),
              tools: newTask.tools,
              schedule: newTask.type === 'recurring' ? newTask.schedule : undefined,
              trigger: newTask.type === 'trigger' ? newTask.trigger : undefined
            }
          : task
      ));
      setEditingTask(null);
      setNewTask({ name: '', description: '', type: 'trigger', workflow: '', tools: [], schedule: '', trigger: '' });
      setShowCreateModal(false);
    }
  };

  const handleDeleteTask = (taskId: string) => {
    setTasks(prev => prev.filter(task => task.id !== taskId));
    if (selectedTask?.id === taskId) {
      setSelectedTask(null);
    }
  };

  const handleToggleStatus = (taskId: string) => {
    setTasks(prev => prev.map(task => 
      task.id === taskId 
        ? { ...task, status: task.status === 'active' ? 'paused' : 'active' }
        : task
    ));
  };

  const handleToolToggle = (tool: string) => {
    setNewTask(prev => ({
      ...prev,
      tools: prev.tools.includes(tool)
        ? prev.tools.filter(t => t !== tool)
        : [...prev.tools, tool]
    }));
  };

  const handleCloseModal = () => {
    setShowCreateModal(false);
    setEditingTask(null);
    setNewTask({ name: '', description: '', type: 'trigger', workflow: '', tools: [], schedule: '', trigger: '' });
  };

  const recurringTasks = tasks.filter(task => task.type === 'recurring');
  const triggerTasks = tasks.filter(task => task.type === 'trigger');

  return (
    <PageLayout
      title="Tasks"
      Icon={BrandIcon as any}
      actions={(
        <button onClick={() => setShowCreateModal(true)} className="flex items-center gap-2 px-4 py-2 rounded-full bg-gradient-to-r from-[#1A1A1A] to-[#333] text-white shadow-lg hover:shadow-xl transition transform hover:-translate-y-0.5">
          <Plus size={16} /> Create Task
        </button>
      )}
    >
      <div className="grid grid-cols-1 lg:grid-cols-[1fr_24rem] gap-6">
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            {/* Recurring Tasks */}
            <section>
              <div className="flex items-center gap-2 mb-6">
                <Calendar className="text-[#9c1c2a]" size={20} />
                <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Recurring Tasks</h2>
              </div>
              <div className="space-y-4">
                {recurringTasks.map((task) => (
                  <div
                    key={task.id}
                    onClick={() => setSelectedTask(task)}
                    className={`p-4 rounded-lg border cursor-pointer transition-colors ${
                      selectedTask?.id === task.id
                        ? 'border-[#9c1c2a] bg-[#1a1a1d]'
                        : 'border-[#2b2b2e] bg-[#141418]/90 hover:bg-[#1c1c1f]'
                    }`}
                  >
                    <div className="flex items-start justify-between mb-2">
                      <h3 className="font-medium text-zinc-100">{task.name}</h3>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleStatus(task.id);
                          }}
                          className={`p-1 rounded transition-colors ${
                            task.status === 'active'
                              ? 'text-green-400 hover:bg-green-400/20'
                              : 'text-zinc-500 hover:bg-zinc-500/20'
                          }`}
                        >
                          {task.status === 'active' ? <Play size={16} /> : <Pause size={16} />}
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleEditTask(task);
                          }}
                          className="p-1 rounded hover:bg-[#2a2a2d] transition-colors"
                        >
                          <Edit size={16} className="text-zinc-400" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteTask(task.id);
                          }}
                          className="p-1 rounded hover:bg-[#2a2a2d] transition-colors"
                        >
                          <Trash2 size={16} className="text-red-400" />
                        </button>
                      </div>
                    </div>
                    <p className="text-sm text-zinc-400 mb-3">{task.description}</p>
                    <div className="flex items-center gap-4 text-xs text-zinc-500">
                      <span className="flex items-center gap-1">
                        <Clock size={12} />
                        {task.schedule}
                      </span>
                      <span className={`px-2 py-1 rounded ${
                        task.status === 'active' ? 'bg-green-500/20 text-green-400' : 'bg-zinc-500/20 text-zinc-400'
                      }`}>
                        {task.status === 'active' ? 'Active' : 'Paused'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            {/* Trigger-based Tasks */}
            <section>
              <div className="flex items-center gap-2 mb-6">
                <Zap className="text-[#9c1c2a]" size={20} />
                <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Trigger-based Tasks</h2>
              </div>
              <div className="space-y-4">
                {triggerTasks.map((task) => (
                  <div
                    key={task.id}
                    onClick={() => setSelectedTask(task)}
                    className={`p-4 rounded-lg border cursor-pointer transition-colors ${
                      selectedTask?.id === task.id
                        ? 'border-[#9c1c2a] bg-[#1a1a1d]'
                        : 'border-[#2b2b2e] bg-[#141418]/90 hover:bg-[#1c1c1f]'
                    }`}
                  >
                    <div className="flex items-start justify-between mb-2">
                      <h3 className="font-medium text-zinc-100">{task.name}</h3>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleStatus(task.id);
                          }}
                          className={`p-1 rounded transition-colors ${
                            task.status === 'active'
                              ? 'text-green-400 hover:bg-green-400/20'
                              : 'text-zinc-500 hover:bg-zinc-500/20'
                          }`}
                        >
                          {task.status === 'active' ? <Play size={16} /> : <Pause size={16} />}
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleEditTask(task);
                          }}
                          className="p-1 rounded hover:bg-[#2a2a2d] transition-colors"
                        >
                          <Edit size={16} className="text-zinc-400" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDeleteTask(task.id);
                          }}
                          className="p-1 rounded hover:bg-[#2a2a2d] transition-colors"
                        >
                          <Trash2 size={16} className="text-red-400" />
                        </button>
                      </div>
                    </div>
                    <p className="text-sm text-zinc-400 mb-3">{task.description}</p>
                    <div className="flex items-center gap-4 text-xs text-zinc-500">
                      <span className="flex items-center gap-1">
                        <Zap size={12} />
                        {task.trigger}
                      </span>
                      <span className={`px-2 py-1 rounded ${
                        task.status === 'active' ? 'bg-green-500/20 text-green-400' : 'bg-zinc-500/20 text-zinc-400'
                      }`}>
                        {task.status === 'active' ? 'Active' : 'Paused'}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </div>

        {/* Task Details Sidebar */}
        {selectedTask && (
        <div className="border border-black/10 rounded-lg bg-white/70 backdrop-blur dark:bg-dark-surface-100 p-6 overflow-y-auto">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-xl font-semibold text-warm-900 dark:text-dark-bg-800">Task Details</h2>
            <button
              onClick={() => setSelectedTask(null)}
              className="p-2 rounded-lg hover:bg-warm-200 dark:hover:bg-dark-surface-200 transition-colors"
            >
              <X size={20} className="text-zinc-400" />
            </button>
          </div>

          <div className="space-y-6">
            {/* Basic Info */}
            <div>
              <h3 className="text-lg font-medium text-warm-900 dark:text-dark-bg-800 mb-2">{selectedTask.name}</h3>
              <p className="text-sm text-warm-600 dark:text-dark-surface-600">{selectedTask.description}</p>
            </div>

            {/* Status */}
            <div className="flex items-center gap-2">
              <span className={`px-3 py-1 rounded-full text-xs font-medium ${
                selectedTask.status === 'active' ? 'bg-green-500/20 text-green-400' : 'bg-zinc-500/20 text-zinc-400'
              }`}>
                {selectedTask.status === 'active' ? 'Active' : 'Paused'}
              </span>
              <span className="text-xs text-zinc-500">
                {selectedTask.type === 'recurring' ? 'Recurring' : 'Trigger-based'}
              </span>
            </div>

            {/* Schedule/Trigger */}
            <div>
              <h4 className="text-sm font-medium text-zinc-300 mb-2">
                {selectedTask.type === 'recurring' ? 'Schedule' : 'Trigger'}
              </h4>
              <p className="text-sm text-zinc-400">
                {selectedTask.type === 'recurring' ? selectedTask.schedule : selectedTask.trigger}
              </p>
            </div>

            {/* Tools */}
            <div>
              <h4 className="text-sm font-medium text-zinc-300 mb-2">Tools Used</h4>
              <div className="flex flex-wrap gap-2">
                {selectedTask.tools.map((tool) => (
                  <span
                    key={tool}
                    className="px-2 py-1 text-xs bg-[#2a2a2d] text-zinc-300 rounded-md"
                  >
                    {tool}
                  </span>
                ))}
              </div>
            </div>

            {/* Workflow */}
            <div>
              <h4 className="text-sm font-medium text-zinc-300 mb-2">Workflow</h4>
              <div className="bg-[#0a0a0a] rounded-lg p-4">
                <pre className="text-sm text-zinc-300 whitespace-pre-wrap font-mono">
                  {selectedTask.workflow}
                </pre>
              </div>
            </div>

            {/* Execution Info */}
            <div className="space-y-3">
              <div>
                <h4 className="text-sm font-medium text-zinc-300 mb-1">Last Run</h4>
                <p className="text-sm text-zinc-400">{selectedTask.lastRun}</p>
              </div>
              <div>
                <h4 className="text-sm font-medium text-zinc-300 mb-1">Next Run</h4>
                <p className="text-sm text-zinc-400">{selectedTask.nextRun}</p>
              </div>
            </div>

            {/* Actions */}
            <div className="flex gap-3 pt-4 border-t border-[#2b2b2e]">
              <button
                onClick={() => handleToggleStatus(selectedTask.id)}
                className={`flex-1 px-4 py-2 rounded-lg transition-colors ${
                  selectedTask.status === 'active'
                    ? 'bg-zinc-500/20 text-zinc-300 hover:bg-zinc-500/30'
                    : 'bg-green-500/20 text-green-400 hover:bg-green-500/30'
                }`}
              >
                {selectedTask.status === 'active' ? 'Pause Task' : 'Resume Task'}
              </button>
              <button
                onClick={() => handleEditTask(selectedTask)}
                className="flex-1 px-4 py-2 rounded-lg bg-[#2a2a2d] text-white hover:bg-[#3a3a3d] transition-colors"
              >
                Edit Task
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Create/Edit Task Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-[#1a1a1d] rounded-2xl p-6 max-w-2xl w-full mx-4 max-h-[90vh] overflow-y-auto">
            {/* Header */}
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-semibold text-white">
                {editingTask ? 'Edit Task' : 'Create New Task'}
              </h3>
              <button
                onClick={handleCloseModal}
                className="p-2 rounded-lg hover:bg-[#2a2a2d] transition-colors"
              >
                <X size={20} className="text-zinc-400" />
              </button>
            </div>

            <div className="space-y-6">
              {/* Task Name */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  Task Name *
                </label>
                <input
                  type="text"
                  value={newTask.name}
                  onChange={(e) => setNewTask(prev => ({ ...prev, name: e.target.value }))}
                  className="w-full p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white placeholder-zinc-500 focus:border-[#9c1c2a] focus:outline-none"
                  placeholder="Enter task name..."
                />
              </div>

              {/* Task Description */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  Description *
                </label>
                <textarea
                  value={newTask.description}
                  onChange={(e) => setNewTask(prev => ({ ...prev, description: e.target.value }))}
                  rows={3}
                  className="w-full p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white placeholder-zinc-500 focus:border-[#9c1c2a] focus:outline-none resize-none"
                  placeholder="Describe what this task does..."
                />
              </div>

              {/* Task Type */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  Task Type *
                </label>
                <div className="flex gap-4">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      value="trigger"
                      checked={newTask.type === 'trigger'}
                      onChange={(e) => setNewTask(prev => ({ ...prev, type: e.target.value as 'trigger' }))}
                      className="text-[#9c1c2a] focus:ring-[#9c1c2a]"
                    />
                    <span className="text-zinc-300">Trigger-based</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      value="recurring"
                      checked={newTask.type === 'recurring'}
                      onChange={(e) => setNewTask(prev => ({ ...prev, type: e.target.value as 'recurring' }))}
                      className="text-[#9c1c2a] focus:ring-[#9c1c2a]"
                    />
                    <span className="text-zinc-300">Recurring</span>
                  </label>
                </div>
              </div>

              {/* Schedule/Trigger */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  {newTask.type === 'recurring' ? 'Schedule' : 'Trigger Condition'} *
                </label>
                <input
                  type="text"
                  value={newTask.type === 'recurring' ? newTask.schedule : newTask.trigger}
                  onChange={(e) => setNewTask(prev => ({
                    ...prev,
                    [newTask.type === 'recurring' ? 'schedule' : 'trigger']: e.target.value
                  }))}
                  className="w-full p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white placeholder-zinc-500 focus:border-[#9c1c2a] focus:outline-none"
                  placeholder={newTask.type === 'recurring' ? 'e.g., Every Friday at 5:00 PM' : 'e.g., New email received from specific sender'}
                />
              </div>

              {/* Workflow */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  Workflow Steps *
                </label>
                <textarea
                  value={newTask.workflow}
                  onChange={(e) => setNewTask(prev => ({ ...prev, workflow: e.target.value }))}
                  rows={6}
                  className="w-full p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white placeholder-zinc-500 focus:border-[#9c1c2a] focus:outline-none resize-none font-mono text-sm"
                  placeholder="1. First step...
2. Second step...
3. Third step..."
                />
              </div>

              {/* Tools */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">
                  Tools Used
                </label>
                <div className="grid grid-cols-2 gap-2 max-h-40 overflow-y-auto">
                  {availableTools.map((tool) => (
                    <label key={tool} className="flex items-center gap-2 p-2 rounded-lg hover:bg-[#2a2a2d] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={newTask.tools.includes(tool)}
                        onChange={() => handleToolToggle(tool)}
                        className="rounded border-[#3a3a3d] bg-[#2a2a2d] text-[#9c1c2a] focus:ring-[#9c1c2a]"
                      />
                      <span className="text-sm text-zinc-300">{tool}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-3 pt-4">
                <button
                  onClick={handleCloseModal}
                  className="flex-1 px-4 py-2 rounded-lg bg-[#2a2a2d] text-white hover:bg-[#3a3a3d] transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={editingTask ? handleUpdateTask : handleCreateTask}
                  disabled={!newTask.name.trim() || !newTask.description.trim() || !newTask.workflow.trim()}
                  className="flex-1 px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  <Save size={16} />
                  {editingTask ? 'Update Task' : 'Create Task'}
                </button>
              </div>
            </div>
          </div>
        </div>
        )}
      </div>

      {/* Create/Edit Task Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-[#1a1a1d] rounded-2xl p-6 max-w-2xl w-full mx-4 max-h-[90vh] overflow-y-auto">
            {/* Header */}
            <div className="flex items-center justify-between mb-6">
              <h3 className="text-xl font-semibold text-white">
                {editingTask ? 'Edit Task' : 'Create New Task'}
              </h3>
              <button onClick={handleCloseModal} className="p-2 rounded-lg hover:bg-[#2a2a2d] transition-colors">
                <X size={20} className="text-zinc-400" />
              </button>
            </div>
            {/* Body */}
            <div className="space-y-6">
              {/* Task Name */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">Task Name *</label>
                <input type="text" value={newTask.name} onChange={(e)=>setNewTask(prev=>({...prev,name:e.target.value}))} className="w-full p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white placeholder-zinc-500 focus:border-[#9c1c2a] focus:outline-none" placeholder="Enter task name..." />
              </div>
              {/* Description */}
              <div>
                <label className="block text-sm font-medium text-zinc-300 mb-2">Description *</label>
                <textarea value={newTask.description} onChange={(e)=>setNewTask(prev=>({...prev,description:e.target.value}))} rows={3} className="w-full p-3 rounded-lg bg-[#2a2a2d] border border-[#3a3a3d] text-white placeholder-zinc-500 focus:border-[#9c1c2a] focus:outline-none resize-none" placeholder="Describe what this task does..." />
              </div>
              {/* Actions */}
              <div className="flex gap-3 pt-4">
                <button onClick={handleCloseModal} className="flex-1 px-4 py-2 rounded-lg bg-[#2a2a2d] text-white hover:bg-[#3a3a3d] transition-colors">Cancel</button>
                <button onClick={editingTask ? handleUpdateTask : handleCreateTask} disabled={!newTask.name.trim() || !newTask.description.trim()} className="flex-1 px-4 py-2 rounded-lg bg-[#9c1c2a] text-white hover:bg-[#b71c2a] transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2">
                  <Save size={16} />{editingTask ? 'Update Task' : 'Create Task'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </PageLayout>
  );
}

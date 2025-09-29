import { useState, useRef, useCallback, useEffect } from 'react';

interface VariableSuggestion {
  name: string;
  type: string;
  description?: string;
  required?: boolean;
}

interface AutocompleteTextareaProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
  className?: string;
  inputSchema?: any;
}

export function AutocompleteTextarea({
  value,
  onChange,
  placeholder,
  rows = 4,
  className,
  inputSchema
}: AutocompleteTextareaProps) {
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [suggestions, setSuggestions] = useState<VariableSuggestion[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [cursorPosition, setCursorPosition] = useState(0);
  const [triggerPosition, setTriggerPosition] = useState(0);
  const [dropdownPosition, setDropdownPosition] = useState({ top: 0, left: 0 });

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);

  // Extract variables from input schema
  const extractVariables = useCallback((): VariableSuggestion[] => {
    if (!inputSchema?.properties) return [];

    return Object.entries(inputSchema.properties).map(([key, schema]: [string, any]) => ({
      name: key,
      type: schema.type || 'unknown',
      description: schema.description,
      required: inputSchema.required?.includes(key) || false
    }));
  }, [inputSchema]);

  // Calculate dropdown position based on cursor
  const calculateDropdownPosition = useCallback((textarea: HTMLTextAreaElement, cursorPos: number) => {
    const textBeforeCursor = textarea.value.substring(0, cursorPos);
    const lines = textBeforeCursor.split('\n');
    const currentLineIndex = lines.length - 1;
    const currentLineText = lines[currentLineIndex];

    // Basic positioning - this could be enhanced with more precise calculation
    const lineHeight = 20; // Approximate line height
    const charWidth = 8; // Approximate character width

    const top = (currentLineIndex + 1) * lineHeight + 5; // Add some offset
    const left = Math.min(currentLineText.length * charWidth, textarea.clientWidth - 200);

    return { top, left };
  }, []);

  // Handle text change and trigger detection
  const handleTextChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newValue = e.target.value;
    const cursorPos = e.target.selectionStart;

    onChange(newValue);
    setCursorPosition(cursorPos);

    // Check for trigger pattern: ${
    const textBeforeCursor = newValue.substring(0, cursorPos);
    const triggerMatch = textBeforeCursor.match(/\$\{([^}]*)$/);

    if (triggerMatch) {
      const partialText = triggerMatch[1];
      const availableVars = extractVariables();
      const filteredVars = availableVars.filter(v =>
        v.name.toLowerCase().includes(partialText.toLowerCase())
      );

      if (filteredVars.length > 0) {
        setSuggestions(filteredVars);
        setSelectedIndex(0);
        setShowSuggestions(true);
        setTriggerPosition(cursorPos - partialText.length);

        // Calculate position for dropdown
        const position = calculateDropdownPosition(e.target, cursorPos);
        setDropdownPosition(position);
      } else {
        setShowSuggestions(false);
      }
    } else {
      setShowSuggestions(false);
    }
  }, [onChange, extractVariables, calculateDropdownPosition]);

  // Handle keyboard navigation
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!showSuggestions) return;

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setSelectedIndex(prev => Math.min(prev + 1, suggestions.length - 1));
        break;

      case 'ArrowUp':
        e.preventDefault();
        setSelectedIndex(prev => Math.max(prev - 1, 0));
        break;

      case 'Enter':
      case 'Tab':
        e.preventDefault();
        if (suggestions[selectedIndex]) {
          insertSuggestion(suggestions[selectedIndex]);
        }
        break;

      case 'Escape':
        e.preventDefault();
        setShowSuggestions(false);
        break;
    }
  }, [showSuggestions, suggestions, selectedIndex]);

  // Insert selected suggestion
  const insertSuggestion = useCallback((suggestion: VariableSuggestion) => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    const beforeTrigger = value.substring(0, value.lastIndexOf('${'));
    const afterCursor = value.substring(cursorPosition);
    const newValue = `${beforeTrigger}\${${suggestion.name}}${afterCursor}`;

    onChange(newValue);
    setShowSuggestions(false);

    // Set cursor position after the inserted variable
    setTimeout(() => {
      const newCursorPos = beforeTrigger.length + suggestion.name.length + 3; // ${name}
      textarea.setSelectionRange(newCursorPos, newCursorPos);
      textarea.focus();
    }, 0);
  }, [value, cursorPosition, onChange]);

  // Handle suggestion click
  const handleSuggestionClick = useCallback((suggestion: VariableSuggestion) => {
    insertSuggestion(suggestion);
  }, [insertSuggestion]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(event.target as Node) &&
        !textareaRef.current?.contains(event.target as Node)
      ) {
        setShowSuggestions(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return (
    <div className="relative">
      <textarea
        ref={textareaRef}
        className={className}
        rows={rows}
        value={value}
        onChange={handleTextChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
      />

      {showSuggestions && suggestions.length > 0 && (
        <div
          ref={dropdownRef}
          className="absolute z-50 bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-600 rounded-lg shadow-lg max-h-48 overflow-y-auto min-w-64"
          style={{
            top: dropdownPosition.top,
            left: dropdownPosition.left
          }}
        >
          {suggestions.map((suggestion, index) => (
            <div
              key={suggestion.name}
              className={`px-3 py-2 cursor-pointer transition-colors ${
                index === selectedIndex
                  ? 'bg-sky-100 dark:bg-sky-900/30 text-sky-800 dark:text-sky-200'
                  : 'hover:bg-neutral-100 dark:hover:bg-neutral-700 text-neutral-900 dark:text-neutral-100'
              }`}
              onClick={() => handleSuggestionClick(suggestion)}
              onMouseEnter={() => setSelectedIndex(index)}
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <code className="text-sm font-mono bg-neutral-200 dark:bg-neutral-700 px-1.5 py-0.5 rounded">
                    {suggestion.name}
                  </code>
                  {suggestion.required && (
                    <span className="text-xs px-1.5 py-0.5 bg-red-100 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded">
                      Required
                    </span>
                  )}
                </div>
                <span className="text-xs px-1.5 py-0.5 bg-purple-100 dark:bg-purple-900/20 text-purple-700 dark:text-purple-400 rounded">
                  {suggestion.type}
                </span>
              </div>
              {suggestion.description && (
                <div className="text-xs text-neutral-600 dark:text-neutral-400 mt-1">
                  {suggestion.description}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
import { execFile } from 'node:child_process';
import type { MathSandboxStatus, MathTestResult } from '@ocs-answer/shared';

export const DEFAULT_MATH_TEST_CODE = `import sympy as sp
x = sp.Symbol('x')
M = sp.Matrix([[x, 1, 2, x], [-1, 0, x, 4], [5, x, 2, 1], [x, 0, 0, 2]])
RESULT = sp.expand(M.det()).coeff(x, 3)`;

const PYTHON_STATUS_SCRIPT = `
import json, platform
pkgs = {}
for name in ('sympy', 'numpy', 'scipy'):
    try:
        mod = __import__(name)
        pkgs[name] = getattr(mod, '__version__', 'installed')
    except Exception:
        pkgs[name] = None
print(json.dumps({'pythonVersion': platform.python_version(), 'packages': pkgs}, ensure_ascii=True))
`.trim();

/**
 * AST-validated Python execution harness:
 * - Reads untrusted snippet from stdin (zero shell/arg injection)
 * - Parses AST and strictly enforces import/name/attribute whitelist BEFORE exec
 * - Executes with restricted builtins & runtime __import__ gate
 * - Captures stdout separately and returns JSON { ok, result, latexResult, stdout, error }
 */
const PYTHON_SANDBOX_WRAPPER = `
import ast, io, json, sys, contextlib

ALLOWED_MODULES = {
    'sympy', 'math', 'cmath', 'fractions', 'decimal',
    'itertools', 'functools', 'statistics', 'numpy', 'scipy'
}

BLOCKED_NAMES = {
    'open', 'exec', 'eval', 'compile', '__import__',
    'getattr', 'setattr', 'delattr', 'hasattr',
    'globals', 'locals', 'vars', 'dir', 'input', 'breakpoint',
    'memoryview', 'type', 'object', 'super', 'builtins',
    'os', 'sys', 'subprocess', 'socket', 'http', 'urllib',
    'pathlib', 'shutil', 'ctypes', 'pickle', 'importlib',
    'io', 'signal', 'threading', 'multiprocessing', 'inspect', 'gc'
}

def validate_ast(code: str):
    tree = ast.parse(code, mode='exec')
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split('.')[0]
                if root not in ALLOWED_MODULES:
                    raise ValueError(f"Disallowed import module: {alias.name}")
        elif isinstance(node, ast.ImportFrom):
            if node.level != 0 or not node.module:
                raise ValueError("Relative imports are disallowed")
            root = node.module.split('.')[0]
            if root not in ALLOWED_MODULES:
                raise ValueError(f"Disallowed import module: {node.module}")
            for alias in node.names:
                if alias.name.startswith('_'):
                    raise ValueError(f"Disallowed private import: {alias.name}")
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith('_'):
                raise ValueError(f"Disallowed attribute access: {node.attr}")
        elif isinstance(node, ast.Name):
            if node.id.startswith('__') or node.id in BLOCKED_NAMES:
                raise ValueError(f"Disallowed identifier: {node.id}")
    return tree

def safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if level != 0:
        raise ImportError("Relative imports are disallowed")
    root = str(name).split('.')[0]
    if root not in ALLOWED_MODULES:
        raise ImportError(f"Disallowed import module: {name}")
    for item in (fromlist or ()):
        if str(item).startswith('_'):
            raise ImportError(f"Disallowed private import: {item}")
    return __import__(name, globals, locals, fromlist, 0)

SAFE_BUILTINS = {
    '__import__': safe_import,
    'abs': abs, 'all': all, 'any': any, 'bin': bin, 'bool': bool,
    'complex': complex, 'dict': dict, 'divmod': divmod, 'enumerate': enumerate,
    'filter': filter, 'float': float, 'frozenset': frozenset, 'hex': hex,
    'int': int, 'isinstance': isinstance, 'len': len, 'list': list,
    'map': map, 'max': max, 'min': min, 'next': next, 'oct': oct, 'ord': ord,
    'pow': pow, 'print': print, 'range': range, 'repr': repr,
    'reversed': reversed, 'round': round, 'set': set, 'slice': slice,
    'sorted': sorted, 'str': str, 'sum': sum, 'tuple': tuple, 'zip': zip,
    'True': True, 'False': False, 'None': None,
    'Exception': Exception, 'ValueError': ValueError,
    'ZeroDivisionError': ZeroDivisionError, 'TypeError': TypeError
}

code = sys.stdin.buffer.read().decode('utf-8', 'replace')
buf = io.StringIO()
try:
    tree = validate_ast(code)
    compiled = compile(tree, '<math-sandbox>', 'exec')
    env = {'__builtins__': SAFE_BUILTINS}
    with contextlib.redirect_stdout(buf):
        exec(compiled, env, env)
    stdout_text = buf.getvalue().strip()
    has_result = 'RESULT' in env and env['RESULT'] is not None
    result_obj = env['RESULT'] if has_result else None
    result_str = str(result_obj) if has_result else stdout_text
    latex_str = ''
    if has_result and 'sympy' in sys.modules:
        try:
            sp_mod = sys.modules['sympy']
            if isinstance(result_obj, (sp_mod.Basic, sp_mod.MatrixBase)):
                latex_str = sp_mod.latex(result_obj)
            elif isinstance(result_obj, (list, tuple, dict, set)):
                latex_str = sp_mod.latex(result_obj)
            else:
                latex_str = str(result_obj)
        except Exception:
            latex_str = str(result_obj)
    elif has_result:
        latex_str = str(result_obj)
    if not result_str:
        print(json.dumps({'ok': False, 'stdout': stdout_text, 'error': '代码执行完成但未给 RESULT 赋值且无输出'}, ensure_ascii=True))
    else:
        print(json.dumps({
            'ok': True,
            'result': result_str[:2000],
            'latexResult': latex_str[:2000],
            'stdout': stdout_text[:2000]
        }, ensure_ascii=True))
except Exception as exc:
    print(json.dumps({
        'ok': False,
        'stdout': buf.getvalue().strip()[:1000],
        'error': f'{type(exc).__name__}: {exc}'
    }, ensure_ascii=True))
`.trim();

function execPython(
  pythonPath: string,
  args: string[],
  stdinText: string | null,
  timeoutMs: number
): Promise<{ stdout: string; stderr: string; timedOut: boolean; error?: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      pythonPath || 'python',
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 512 * 1024,
        windowsHide: true,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          PYTHONUTF8: '1'
        }
      },
      (err, stdout, stderr) => {
        if (err) {
          const killed = Boolean((err as { killed?: boolean }).killed);
          const code = (err as { code?: string | number }).code;
          const timedOut = killed || code === 'ETIMEDOUT';
          resolve({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
            timedOut,
            error: timedOut
              ? `Python 沙箱执行超时 (${timeoutMs}ms)`
              : err.message || String(err)
          });
          return;
        }
        resolve({
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          timedOut: false
        });
      }
    );

    if (stdinText !== null && child.stdin) {
      child.stdin.write(stdinText, 'utf8');
      child.stdin.end();
    }
  });
}

export async function checkMathSandboxStatus(pythonPath = 'python'): Promise<MathSandboxStatus> {
  const execRes = await execPython(pythonPath, ['-I', '-X', 'utf8', '-c', PYTHON_STATUS_SCRIPT], null, 5000);
  if (execRes.error) {
    return {
      available: false,
      packages: {},
      error: execRes.error
    };
  }
  try {
    const parsed = JSON.parse(execRes.stdout.trim()) as {
      pythonVersion?: string;
      packages?: { sympy?: string | null; numpy?: string | null; scipy?: string | null };
    };
    return {
      available: true,
      pythonVersion: parsed.pythonVersion,
      packages: parsed.packages ?? {}
    };
  } catch (err) {
    return {
      available: false,
      packages: {},
      error: `解析 Python 状态输出失败: ${err instanceof Error ? err.message : String(err)}`
    };
  }
}

export function sanitizePythonSnippet(rawCode: string): string {
  // Strip stray lone UTF-16 surrogates that can cause Python UTF-8 codec errors
  let code = rawCode.replace(/[\uD800-\uDFFF]/g, '').trim();
  // Unwrap accidental markdown code fences embedded inside JSON "code"
  const fence = code.match(/^```(?:python|py)?\s*\r?\n?([\s\S]*?)```$/i);
  if (fence?.[1]) {
    code = fence[1].trim();
  }
  // Repair LLM double-escaped newlines/tabs (e.g. "import sympy as sp\\nRESULT = 1")
  if (!code.includes('\n') && code.includes('\\n')) {
    code = code.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  }
  return code.trim();
}

export async function runSandboxedPython(
  code: string,
  options: { pythonPath?: string; timeoutMs?: number } = {}
): Promise<MathTestResult> {
  const startedAt = Date.now();
  const trimmed = sanitizePythonSnippet(code);
  if (!trimmed) {
    return {
      ok: false,
      stdout: '',
      latencyMs: 0,
      error: 'Python 代码为空'
    };
  }

  const timeoutMs = Math.min(10000, Math.max(500, options.timeoutMs ?? 3000));
  const execRes = await execPython(
    options.pythonPath || 'python',
    ['-I', '-X', 'utf8', '-c', PYTHON_SANDBOX_WRAPPER],
    trimmed,
    timeoutMs
  );
  const latencyMs = Date.now() - startedAt;

  if (execRes.timedOut) {
    return {
      ok: false,
      stdout: execRes.stdout.trim(),
      latencyMs,
      error: execRes.error
    };
  }

  // Wrapper always prints structured JSON on stdout even when user code throws
  const outLine = execRes.stdout.trim().split('\n').pop()?.trim() ?? '';
  if (outLine) {
    try {
      const parsed = JSON.parse(outLine) as {
        ok?: boolean;
        result?: string;
        latexResult?: string;
        stdout?: string;
        error?: string;
      };
      return {
        ok: Boolean(parsed.ok),
        result: parsed.result,
        latexResult: parsed.latexResult || undefined,
        stdout: parsed.stdout ?? '',
        latencyMs,
        error: parsed.error
      };
    } catch {
      // Fall through to raw error below
    }
  }

  return {
    ok: false,
    stdout: execRes.stdout.trim(),
    latencyMs,
    error: execRes.error || execRes.stderr.trim() || 'Python 沙箱未返回有效结果'
  };
}

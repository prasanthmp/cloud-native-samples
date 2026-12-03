"""Infer a sample request with AST inspection only; never import user code."""
import ast
import json
import sys
from pathlib import Path

UNKNOWN = object()


def infer(source):
    tree = ast.parse(source)
    handler = next((node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
                    and node.name == 'handler'), None)
    if handler is None:
        raise ValueError('No top-level handler function found in main.py.')
    params = handler.args.posonlyargs + handler.args.args
    roots = {arg.arg: () for arg in params if arg.arg not in ('ctx', 'context', 'self')}
    json_names = {'json'}
    loads_names = set()
    for node in tree.body:
        if isinstance(node, ast.Import):
            json_names.update(alias.asname or alias.name for alias in node.names if alias.name == 'json')
        elif isinstance(node, ast.ImportFrom) and node.module == 'json':
            loads_names.update(alias.asname or alias.name for alias in node.names if alias.name in ('loads', 'load'))

    def literal(node):
        try:
            value = ast.literal_eval(node)
            # Reject bytes, sets, tuples, and other non-JSON literals.
            return json.loads(json.dumps(value, allow_nan=False))
        except (ValueError, TypeError, SyntaxError, OverflowError):
            return UNKNOWN

    def request_path(node):
        if isinstance(node, ast.Name):
            return roots.get(node.id)
        if isinstance(node, ast.Subscript):
            parent = request_path(node.value)
            key = literal(node.slice)
            if parent is not None and (isinstance(key, str) or type(key) is int and 0 <= key < 20):
                return parent + (key,)
        if isinstance(node, ast.Call):
            fn = node.func
            if isinstance(fn, ast.Attribute):
                parent = request_path(fn.value)
                if fn.attr in ('getvalue', 'read', 'decode'):
                    return parent
                if fn.attr == 'get' and node.args:
                    key = literal(node.args[0])
                    if parent is not None and isinstance(key, str):
                        return parent + (key,)
                if isinstance(fn.value, ast.Name) and fn.value.id in json_names and fn.attr in ('loads', 'load') and node.args:
                    return request_path(node.args[0])
            elif isinstance(fn, ast.Name) and fn.id in loads_names and node.args:
                return request_path(node.args[0])
        if isinstance(node, ast.IfExp):
            return request_path(node.body) if request_path(node.body) is not None else request_path(node.orelse)
        if isinstance(node, ast.BoolOp):
            return next((p for item in node.values if (p := request_path(item)) is not None), None)
        return None

    nodes = []
    def collect(node):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            return
        nodes.append(node)
        for child in ast.iter_child_nodes(node):
            collect(child)
    for statement in handler.body:
        collect(statement)
    # Resolve simple assignment aliases, including request.get('nested', {}).
    for _ in range(3):
        for node in nodes:
            if isinstance(node, (ast.Assign, ast.AnnAssign)) and node.value is not None:
                value = request_path(node.value)
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                for target in targets:
                    if isinstance(target, ast.Name) and value is not None:
                        roots[target.id] = value

    parents = {child: parent for parent in nodes for child in ast.iter_child_nodes(parent)}
    fields = {}
    for node in nodes:
        if not isinstance(node, (ast.Call, ast.Subscript)):
            continue
        if isinstance(node, ast.Subscript) and not isinstance(node.ctx, ast.Load):
            continue
        field = request_path(node)
        if not field:
            continue
        default = UNKNOWN
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'get' and len(node.args) > 1:
            default = literal(node.args[1])
        parent = parents.get(node)
        if default is UNKNOWN and isinstance(parent, ast.Call) and isinstance(parent.func, ast.Name):
            default = {'int': 1, 'float': 1.0, 'bool': True, 'str': 'example', 'list': [], 'dict': {}}.get(parent.func.id, UNKNOWN)
        if field not in fields or default is not UNKNOWN:
            fields[field] = default

    payload = {}
    # Insert parents first, then enrich them with any nested reads.
    for field, default in sorted(fields.items(), key=lambda item: len(item[0])):
        current = payload
        for index, key in enumerate(field):
            last = index == len(field) - 1
            if isinstance(current, dict) and isinstance(key, str):
                if last:
                    current[key] = 'example' if default is UNKNOWN else default
                    break
                kind = list if isinstance(field[index + 1], int) else dict
                if not isinstance(current.get(key), kind):
                    current[key] = kind()
                current = current[key]
            elif isinstance(current, list) and type(key) is int:
                while len(current) <= key:
                    current.append(None)
                if last:
                    current[key] = 'example' if default is UNKNOWN else default
                    break
                kind = list if isinstance(field[index + 1], int) else dict
                if not isinstance(current[key], kind):
                    current[key] = kind()
                current = current[key]
            else:
                break
    return payload


if __name__ == '__main__':
    try:
        print(json.dumps(infer(Path(sys.argv[1]).read_text(encoding='utf-8'))))
    except (OSError, SyntaxError, ValueError) as error:
        print(f'Cannot infer request JSON: {error}', file=sys.stderr)
        sys.exit(1)
